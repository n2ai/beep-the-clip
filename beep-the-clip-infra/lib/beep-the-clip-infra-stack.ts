import * as path from 'path';
import * as cdk from 'aws-cdk-lib/core';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as pipes from 'aws-cdk-lib/aws-pipes';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Construct } from 'constructs';

export interface BeepTheClipInfraStackProps extends cdk.StackProps {
  /** Public HTTPS URL of the backend (a tunnel during local development). The Lambda calls it. */
  backendUrl: string;
  /** Shared secret sent in X-Internal-Token. Must equal INTERNAL_API_TOKEN in the backend. */
  internalToken: string;
}

/**
 * Phase 2c: SQS -> EventBridge Pipe -> Step Functions -> Lambda -> backend.
 * The state machine only moves a job through queued -> running -> completed.
 * Rekognition and Transcribe are added in Phase 2d.
 */
export class BeepTheClipInfraStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: BeepTheClipInfraStackProps) {
    super(scope, id, props);

    // The Lambda sends the shared secret, so never allow plain HTTP.
    if (!props.backendUrl.startsWith('https://')) {
      throw new Error('backendUrl must start with https:// because the Lambda sends a secret to it.');
    }
    if (props.internalToken.length < 32) {
      throw new Error('internalToken must be at least 32 characters.');
    }

    cdk.Tags.of(this).add('project', 'beep-the-clip');

    // ---- Queues -------------------------------------------------------
    // Same names as the queues first created by hand, so the backend's
    // SQS_QUEUE_URL and IAM policy keep working. Delete the manual queues
    // before the first deploy, otherwise CloudFormation fails on the name clash.
    const dlq = new sqs.Queue(this, 'AnalysisDlq', {
      queueName: 'beep-the-clip-analysis-dlq',
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });

    const queue = new sqs.Queue(this, 'AnalysisQueue', {
      queueName: 'beep-the-clip-analysis',
      visibilityTimeout: cdk.Duration.seconds(60),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      // AWS suggests at least 5 receives so a throttled pipe does not push good messages to the DLQ.
      deadLetterQueue: { queue: dlq, maxReceiveCount: 5 },
    });

    new cloudwatch.Alarm(this, 'DlqNotEmptyAlarm', {
      alarmName: 'beep-the-clip-analysis-dlq-not-empty',
      alarmDescription: 'A message failed to start an analysis and landed in the dead-letter queue.',
      metric: dlq.metricApproximateNumberOfMessagesVisible({ period: cdk.Duration.minutes(1) }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    // ---- Lambda: tells the backend about job progress -----------------
    const updateJobStatus = new lambda.Function(this, 'UpdateJobStatusFn', {
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'handler.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '..', 'lambda', 'update_job_status')),
      timeout: cdk.Duration.seconds(15),
      memorySize: 128,
      environment: {
        BACKEND_URL: props.backendUrl.replace(/\/+$/, ''),
        // Dev only: this value is visible in the CloudFormation template and the Lambda console.
        INTERNAL_API_TOKEN: props.internalToken,
      },
      logGroup: new logs.LogGroup(this, 'UpdateJobStatusLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });

    // ---- State machine ------------------------------------------------
    // Retry only errors the Lambda marks as temporary.
    const retryTransient: sfn.RetryProps = {
      errors: ['TransientBackendError'],
      interval: cdk.Duration.seconds(5),
      maxAttempts: 3,
      backoffRate: 2,
    };

    const callBackend = (stateId: string, fields: Record<string, unknown>) =>
      new tasks.LambdaInvoke(this, stateId, {
        lambdaFunction: updateJobStatus,
        payload: sfn.TaskInput.fromObject({
          job_id: sfn.JsonPath.stringAt('$.message.job_id'),
          execution_arn: sfn.JsonPath.stringAt('$$.Execution.Id'),
          ...fields,
        }),
        // Keep the original input for the next state.
        resultPath: sfn.JsonPath.DISCARD,
      }).addRetry(retryTransient);

    // The pipe delivers an array of SQS records and `body` is still a JSON string.
    const parseMessage = new sfn.Pass(this, 'ParseMessage', {
      parameters: { 'message.$': 'States.StringToJson($[0].body)' },
    });

    const markRunning = callBackend('MarkRunning', { status: 'running' });

    // Phase 2d replaces this with the parallel Rekognition and Transcribe branches.
    const analysisPlaceholder = new sfn.Wait(this, 'AnalysisPlaceholder', {
      time: sfn.WaitTime.duration(cdk.Duration.seconds(10)),
    });

    const markCompleted = callBackend('MarkCompleted', { status: 'completed' });

    const markFailed = callBackend('MarkFailed', {
      status: 'failed',
      error_message: sfn.JsonPath.format(
        '{}: {}',
        sfn.JsonPath.stringAt('$.error.Error'),
        sfn.JsonPath.stringAt('$.error.Cause'),
      ),
    });
    markFailed.next(
      new sfn.Fail(this, 'JobFailed', { error: 'AnalysisFailed', cause: 'The analysis job failed.' }),
    );

    markRunning.addCatch(markFailed, { resultPath: '$.error' });
    markCompleted.addCatch(markFailed, { resultPath: '$.error' });

    const stateMachine = new sfn.StateMachine(this, 'AnalysisStateMachine', {
      stateMachineName: 'beep-the-clip-analysis',
      stateMachineType: sfn.StateMachineType.STANDARD,
      definitionBody: sfn.DefinitionBody.fromChainable(
        parseMessage.next(markRunning).next(analysisPlaceholder).next(markCompleted),
      ),
      timeout: cdk.Duration.minutes(30),
      logs: {
        destination: new logs.LogGroup(this, 'StateMachineLogs', {
          retention: logs.RetentionDays.ONE_WEEK,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
        level: sfn.LogLevel.ERROR,
      },
    });

    // ---- Pipe: SQS -> state machine -----------------------------------
    const pipeRole = new iam.Role(this, 'AnalysisPipeRole', {
      assumedBy: new iam.ServicePrincipal('pipes.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': cdk.Aws.ACCOUNT_ID } },
      }),
    });
    queue.grantConsumeMessages(pipeRole);
    stateMachine.grantStartExecution(pipeRole);

    const pipe = new pipes.CfnPipe(this, 'AnalysisPipe', {
      name: 'beep-the-clip-analysis',
      roleArn: pipeRole.roleArn,
      source: queue.queueArn,
      sourceParameters: { sqsQueueParameters: { batchSize: 1 } },
      target: stateMachine.stateMachineArn,
      // Standard workflows can only be started asynchronously.
      targetParameters: { stepFunctionStateMachineParameters: { invocationType: 'FIRE_AND_FORGET' } },
    });
    // Create the role's policy before the pipe, or the pipe is created without permissions.
    pipe.node.addDependency(pipeRole);

    new cdk.CfnOutput(this, 'QueueUrl', { value: queue.queueUrl });
    new cdk.CfnOutput(this, 'QueueArn', { value: queue.queueArn });
    new cdk.CfnOutput(this, 'StateMachineArn', { value: stateMachine.stateMachineArn });
  }
}
