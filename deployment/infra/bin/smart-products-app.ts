#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { SmartProductsStack } from '../lib/smart-products-stack';

const app = new cdk.App();

// Fixed configuration settings
const projectName = 'smart-products-demo';
const environment = 'dev';
const connectInstanceAlias = 'smart-products-support';

// Get admin email from context or environment (required)
const adminEmail = app.node.tryGetContext('adminEmail') || process.env.ADMIN_EMAIL;

// Validate required parameters
if (!adminEmail) {
  console.error('ERROR: adminEmail is required. Set via context or ADMIN_EMAIL environment variable.');
  process.exit(1);
}

const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.AWS_REGION || process.env.CDK_DEFAULT_REGION,
};

// Create single monolithic stack
const smartProductsStack = new SmartProductsStack(app, 'SmartProductsTelemetryXStack', {
  projectName,
  environment,
  adminEmail,
  connectInstanceAlias,
  env,
  description: 'Smart Products Telemetry Driven X Demo - Complete Infrastructure',
});

// Apply tags
cdk.Tags.of(smartProductsStack).add('Project', 'SmartProductsTelemetryDrivenX');
cdk.Tags.of(smartProductsStack).add('Environment', environment);
cdk.Tags.of(smartProductsStack).add('ManagedBy', 'CDK');

app.synth();
