#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib/core';
import { BeepTheClipInfraStack } from '../lib/beep-the-clip-infra-stack';

// Provided by deploy.ps1. Never hard-code them here.
const backendUrl = process.env.BACKEND_URL;
const internalToken = process.env.INTERNAL_API_TOKEN;
if (!backendUrl || !internalToken) {
  throw new Error('Set BACKEND_URL and INTERNAL_API_TOKEN. Run deploy.ps1 instead of calling cdk directly.');
}

const app = new cdk.App();
new BeepTheClipInfraStack(app, 'BeepTheClipInfra', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'us-east-2' },
  backendUrl,
  internalToken,
  // Must match S3_BUCKET_NAME in the backend. Not a secret.
  videoBucketName: process.env.VIDEO_BUCKET_NAME ?? 'beep-the-clip-videos',
});
