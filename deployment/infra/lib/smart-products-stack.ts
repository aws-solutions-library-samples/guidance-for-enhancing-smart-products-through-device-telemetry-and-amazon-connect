import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3assets from 'aws-cdk-lib/aws-s3-assets';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as glue from 'aws-cdk-lib/aws-glue';
import * as iot from 'aws-cdk-lib/aws-iot';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as kinesisfirehose from 'aws-cdk-lib/aws-kinesisfirehose';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as connect from 'aws-cdk-lib/aws-connect';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as cf from 'aws-cdk-lib/aws-cloudfront';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import { Provider } from 'aws-cdk-lib/custom-resources';
import * as path from 'path';

export interface SmartProductsStackProps extends cdk.StackProps {
  readonly projectName: string;
  readonly environment: string;
  readonly adminEmail: string;
  readonly connectInstanceAlias: string;
}

export class SmartProductsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: SmartProductsStackProps) {
    super(scope, id, {
      ...props,
      description: 'Guidance on Enhancing Smart Products through Device Telemetry and Amazon Connect on AWS (SO9677)',
    });

    const { projectName, environment, adminEmail, connectInstanceAlias } = props;

    // ============================================================================
    // STORAGE LAYER - S3 BUCKETS
    // ============================================================================

    const telemetryBucket = new s3.Bucket(this, 'TelemetryDataBucket', {
      bucketName: `${projectName}-telemetry-${cdk.Aws.ACCOUNT_ID}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      lifecycleRules: [
        {
          id: 'DeleteAfter30Days',
          enabled: true,
          expiration: cdk.Duration.days(30),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const athenaResultsBucket = new s3.Bucket(this, 'AthenaResultsBucket', {
      bucketName: `${projectName}-athena-results-${cdk.Aws.ACCOUNT_ID}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      lifecycleRules: [
        {
          id: 'DeleteAfter7Days',
          enabled: true,
          expiration: cdk.Duration.days(7),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // ============================================================================
    // STORAGE LAYER - DYNAMODB TABLES
    // ============================================================================

    const deviceStateTable = new dynamodb.Table(this, 'DeviceStateTable', {
      tableName: `${projectName}-device-state`,
      partitionKey: {
        name: 'device_id',
        type: dynamodb.AttributeType.STRING,
      },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      stream: dynamodb.StreamViewType.NEW_AND_OLD_IMAGES,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    deviceStateTable.addGlobalSecondaryIndex({
      indexName: 'building-index',
      partitionKey: {
        name: 'building_id',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'last_update',
        type: dynamodb.AttributeType.NUMBER,
      },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const alertsTable = new dynamodb.Table(this, 'AlertsTable', {
      tableName: `${projectName}-alerts`,
      partitionKey: {
        name: 'alert_id',
        type: dynamodb.AttributeType.STRING,
      },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    alertsTable.addGlobalSecondaryIndex({
      indexName: 'device-index',
      partitionKey: {
        name: 'device_id',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'timestamp',
        type: dynamodb.AttributeType.NUMBER,
      },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const diagnosticsTable = new dynamodb.Table(this, 'DiagnosticsTable', {
      tableName: `${projectName}-diagnostics`,
      partitionKey: {
        name: 'device_id',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'timestamp',
        type: dynamodb.AttributeType.NUMBER,
      },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const diagnosticsDeepDivesTable = new dynamodb.Table(this, 'DiagnosticsDeepDivesTable', {
      tableName: `${projectName}-diagnostics-deep-dives`,
      partitionKey: {
        name: 'report_id',
        type: dynamodb.AttributeType.STRING,
      },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    diagnosticsDeepDivesTable.addGlobalSecondaryIndex({
      indexName: 'device-index',
      partitionKey: {
        name: 'device_id',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'created_timestamp',
        type: dynamodb.AttributeType.NUMBER,
      },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // ============================================================================
    // STORAGE LAYER - SNS TOPIC
    // ============================================================================

    const alertTopic = new sns.Topic(this, 'AlertTopic', {
      topicName: `${projectName}-alerts`,
      displayName: 'Smart Products Telemetry X Alerts',
    });

    alertTopic.addSubscription(new subscriptions.EmailSubscription(adminEmail));

    // ============================================================================
    // STORAGE LAYER - GLUE CATALOG
    // ============================================================================

    const glueDatabase = new glue.CfnDatabase(this, 'GlueDatabase', {
      catalogId: cdk.Aws.ACCOUNT_ID,
      databaseInput: {
        name: `${projectName}_telemetry_db`.replace(/-/g, '_'),
        description: 'Telemetry data database for Athena queries',
      },
    });

    const glueTable = new glue.CfnTable(this, 'GlueTable', {
      catalogId: cdk.Aws.ACCOUNT_ID,
      databaseName: glueDatabase.ref,
      tableInput: {
        name: 'telemetry_data',
        tableType: 'EXTERNAL_TABLE',
        storageDescriptor: {
          columns: [
            { name: 'printer_id', type: 'string' },
            { name: 'timestamp', type: 'bigint' },
            { name: 'device_type', type: 'string' },
            { name: 'building_id', type: 'string' },
            { name: 'floor', type: 'int' },
            { name: 'zone', type: 'string' },
            { name: 'nozzle_temperature', type: 'double' },
            { name: 'nozzle_temp_status', type: 'string' },
            { name: 'bed_temperature', type: 'double' },
            { name: 'bed_temp_status', type: 'string' },
            { name: 'chamber_temperature', type: 'double' },
            { name: 'chamber_temp_status', type: 'string' },
            { name: 'x_axis_load', type: 'double' },
            { name: 'y_axis_load', type: 'double' },
            { name: 'z_axis_load', type: 'double' },
            { name: 'vibration_rms', type: 'double' },
            { name: 'vibration_threshold_exceeded', type: 'boolean' },
            { name: 'position_x', type: 'double' },
            { name: 'position_y', type: 'double' },
            { name: 'position_z', type: 'double' },
            { name: 'extruder_velocity', type: 'double' },
            { name: 'extruder_torque', type: 'double' },
            { name: 'extruder_load_pct', type: 'int' },
            { name: 'nozzle_accumulated_time', type: 'double' },
            { name: 'filament_remaining_meters', type: 'double' },
            { name: 'service_interval_hours', type: 'int' },
            { name: 'execution_state', type: 'string' },
            { name: 'controller_mode', type: 'string' },
            { name: 'system_condition_level', type: 'string' },
            { name: 'system_condition_code', type: 'string' },
            { name: 'system_condition_description', type: 'string' },
            { name: 'oee_availability', type: 'double' },
            { name: 'oee_performance', type: 'double' },
            { name: 'oee_quality', type: 'double' },
            { name: 'firmware_version', type: 'string' },
          ],
          location: `s3://${telemetryBucket.bucketName}/raw/`,
          inputFormat: 'org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat',
          outputFormat: 'org.apache.hadoop.hive.ql.io.parquet.MapredParquetOutputFormat',
          serdeInfo: {
            serializationLibrary: 'org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe',
          },
        },
        partitionKeys: [
          { name: 'year', type: 'int' },
          { name: 'month', type: 'int' },
          { name: 'day', type: 'int' },
          { name: 'hour', type: 'int' },
        ],
      },
    });

    // ============================================================================
    // IOT PROCESSING LAYER - IAM ROLES
    // ============================================================================

    const lambdaExecutionRole = new iam.Role(this, 'LambdaExecutionRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
    });

    deviceStateTable.grantReadWriteData(lambdaExecutionRole);
    alertsTable.grantReadWriteData(lambdaExecutionRole);
    diagnosticsTable.grantReadWriteData(lambdaExecutionRole);
    diagnosticsDeepDivesTable.grantReadWriteData(lambdaExecutionRole);
    alertTopic.grantPublish(lambdaExecutionRole);

    lambdaExecutionRole.addToPolicy(new iam.PolicyStatement({
      actions: [
        'athena:StartQueryExecution',
        'athena:GetQueryExecution',
        'athena:GetQueryResults',
        'glue:GetDatabase',
        'glue:GetTable',
        'glue:GetPartitions',
      ],
      resources: ['*'],
    }));

    telemetryBucket.grantReadWrite(lambdaExecutionRole);
    athenaResultsBucket.grantReadWrite(lambdaExecutionRole);

    // Create Lambda first so we can reference it in the role
    const dataTransformLambda = new lambda.Function(this, 'DataTransformLambda', {
      functionName: `${projectName}-data-transform`,
      runtime: lambda.Runtime.PYTHON_3_11,
      handler: 'index.lambda_handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/data-transform')),
      timeout: cdk.Duration.seconds(60),
      memorySize: 256,
      role: lambdaExecutionRole,
    });

    const firehoseDeliveryRole = new iam.Role(this, 'FirehoseDeliveryRole', {
      assumedBy: new iam.ServicePrincipal('firehose.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('CloudWatchLogsFullAccess'),
      ],
      inlinePolicies: {
        FirehoseS3Access: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: [
                's3:PutObject',
                's3:GetObject',
                's3:ListBucket',
                's3:GetBucketLocation',
              ],
              resources: [
                telemetryBucket.bucketArn,
                `${telemetryBucket.bucketArn}/*`,
              ],
            }),
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: [
                'lambda:InvokeFunction',
              ],
              resources: [dataTransformLambda.functionArn],
            }),
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: [
                'glue:GetDatabase',
                'glue:GetTable',
                'glue:GetTableVersion',
                'glue:GetTableVersions',
              ],
              resources: ['*'],
            }),
          ],
        }),
      },
    });

    const iotRuleRole = new iam.Role(this, 'IoTRuleRole', {
      assumedBy: new iam.ServicePrincipal('iot.amazonaws.com'),
    });

    deviceStateTable.grantWriteData(iotRuleRole);
    diagnosticsTable.grantWriteData(iotRuleRole);

    // ============================================================================
    // IOT PROCESSING LAYER - LAMBDA FUNCTIONS (continued)
    // ============================================================================
    // dataTransformLambda created earlier for Firehose role reference

    const anomalyDetectorLambda = new lambda.Function(this, 'AnomalyDetectorLambda', {
      functionName: `${projectName}-anomaly-detector`,
      runtime: lambda.Runtime.PYTHON_3_11,
      handler: 'index.lambda_handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/anomaly-detector')),
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      role: lambdaExecutionRole,
      environment: {
        DEVICE_STATE_TABLE: deviceStateTable.tableName,
        ALERTS_TABLE: alertsTable.tableName,
        ALERT_TOPIC_ARN: alertTopic.topicArn,
      },
    });

    // Lambda invoke permission already in Firehose role inline policy

    // ============================================================================
    // IOT PROCESSING LAYER - KINESIS FIREHOSE
    // ============================================================================

    const firehoseLogGroup = new logs.LogGroup(this, 'FirehoseLogGroup', {
      logGroupName: `/aws/kinesisfirehose/${projectName}-telemetry-stream`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const firehoseLogStream = new logs.LogStream(this, 'FirehoseLogStream', {
      logGroup: firehoseLogGroup,
      logStreamName: 'S3Delivery',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const telemetryFirehose = new kinesisfirehose.CfnDeliveryStream(this, 'TelemetryFirehose', {
      deliveryStreamName: `${projectName}-telemetry-stream`,
      deliveryStreamType: 'DirectPut',
      extendedS3DestinationConfiguration: {
        bucketArn: telemetryBucket.bucketArn,
        roleArn: firehoseDeliveryRole.roleArn,
        prefix: 'raw/year=!{timestamp:yyyy}/month=!{timestamp:MM}/day=!{timestamp:dd}/hour=!{timestamp:HH}/',
        errorOutputPrefix: 'errors/!{firehose:error-output-type}/',
        bufferingHints: {
          sizeInMBs: 64,
          intervalInSeconds: 300,
        },
        compressionFormat: 'UNCOMPRESSED',
        cloudWatchLoggingOptions: {
          enabled: true,
          logGroupName: firehoseLogGroup.logGroupName,
          logStreamName: firehoseLogStream.logStreamName,
        },
        processingConfiguration: {
          enabled: true,
          processors: [
            {
              type: 'Lambda',
              parameters: [
                {
                  parameterName: 'LambdaArn',
                  parameterValue: dataTransformLambda.functionArn,
                },
              ],
            },
          ],
        },
        dataFormatConversionConfiguration: {
          enabled: true,
          schemaConfiguration: {
            databaseName: glueDatabase.ref,
            tableName: glueTable.ref,
            region: cdk.Aws.REGION,
            roleArn: firehoseDeliveryRole.roleArn,
          },
          inputFormatConfiguration: {
            deserializer: {
              openXJsonSerDe: {},
            },
          },
          outputFormatConfiguration: {
            serializer: {
              parquetSerDe: {
                compression: 'SNAPPY',
              },
            },
          },
        },
      },
    });

    // Add CloudFormation dependencies for Glue resources
    telemetryFirehose.addDependency(glueDatabase);
    telemetryFirehose.addDependency(glueTable);

    iotRuleRole.addToPolicy(new iam.PolicyStatement({
      actions: ['firehose:PutRecord', 'firehose:PutRecordBatch'],
      resources: [telemetryFirehose.attrArn],
    }));

    anomalyDetectorLambda.grantInvoke(iotRuleRole);

    // ============================================================================
    // IOT PROCESSING LAYER - IOT CORE RESOURCES
    // ============================================================================

    // ============================================================================
    // IOT CREDENTIAL PROVIDER - IAM ROLE + ROLE ALIAS
    // ============================================================================

    // IAM role that IoT assumes when a device presents its certificate.
    // The simulator needs: IoT endpoint discovery + DynamoDB reads for device state.
    const iotCredProviderRole = new iam.Role(this, 'IoTCredProviderRole', {
      roleName: `${projectName}-iot-device-role`,
      assumedBy: new iam.ServicePrincipal('credentials.iot.amazonaws.com'),
      description: 'Role assumed by IoT devices via credential provider (mTLS cert exchange)',
      maxSessionDuration: cdk.Duration.hours(12),
    });

    // Allow IoT endpoint discovery (needed by simulator.py boto3 calls)
    iotCredProviderRole.addToPolicy(new iam.PolicyStatement({
      sid: 'IoTEndpointDiscovery',
      actions: ['iot:DescribeEndpoint'],
      resources: ['*'],
    }));

    // Allow IoT thing operations (list things for credential validation)
    iotCredProviderRole.addToPolicy(new iam.PolicyStatement({
      sid: 'IoTThingRead',
      actions: ['iot:ListThings', 'iot:DescribeThing'],
      resources: ['*'],
    }));

    // Read device state (optional, mirrors what backend uses)
    deviceStateTable.grantReadData(iotCredProviderRole);

    // IoT Role Alias — devices exchange their cert for STS credentials using this alias
    const iotRoleAlias = new iot.CfnRoleAlias(this, 'IoTRoleAlias', {
      roleAlias: `${projectName}-device-role-alias`,
      roleArn: iotCredProviderRole.roleArn,
      credentialDurationSeconds: 43200, // 12 hours
    });

    const iotPolicy = new iot.CfnPolicy(this, 'IoTPolicy', {
      policyName: `${projectName}-device-policy`,
      policyDocument: {
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Action: ['iot:Connect'],
            Resource: [`arn:aws:iot:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:client/\${iot:ClientId}`],
          },
          {
            Effect: 'Allow',
            Action: ['iot:Publish'],
            Resource: [
              `arn:aws:iot:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:topic/device/*/telemetry`,
              `arn:aws:iot:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:topic/device/*/diagnostics`,
            ],
          },
          {
            Effect: 'Allow',
            Action: ['iot:Subscribe'],
            Resource: [
              `arn:aws:iot:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:topicfilter/device/*/commands`,
            ],
          },
          {
            Effect: 'Allow',
            Action: ['iot:Receive'],
            Resource: [
              `arn:aws:iot:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:topic/device/*/commands`,
            ],
          },
          {
            Effect: 'Allow',
            Action: ['iot:AssumeRoleWithCertificate'],
            Resource: [iotRoleAlias.attrRoleAliasArn],
          },
        ],
      },
    });

    new iot.CfnTopicRule(this, 'IoTRuleDynamoDB', {
      ruleName: `${projectName}_update_device_state`.replace(/-/g, '_'),
      topicRulePayload: {
        sql: `SELECT 
          printer_id as device_id,
          timestamp() as last_update,
          timestamp as device_timestamp,
          thermal_and_environmental.nozzle_temperature.value as nozzle_temp,
          thermal_and_environmental.nozzle_temperature.unit as nozzle_temp_unit,
          thermal_and_environmental.nozzle_temperature.status as nozzle_temp_status,
          thermal_and_environmental.bed_temperature.value as bed_temp,
          thermal_and_environmental.bed_temperature.unit as bed_temp_unit,
          thermal_and_environmental.bed_temperature.status as bed_temp_status,
          thermal_and_environmental.chamber_temperature.value as chamber_temp,
          thermal_and_environmental.chamber_temperature.unit as chamber_temp_unit,
          thermal_and_environmental.chamber_temperature.status as chamber_temp_status,
          mechanical_and_motion_health.axis_load.x_axis as x_axis_load,
          mechanical_and_motion_health.axis_load.y_axis as y_axis_load,
          mechanical_and_motion_health.axis_load.z_axis as z_axis_load,
          mechanical_and_motion_health.axis_load.unit as axis_load_unit,
          mechanical_and_motion_health.vibration_rms.value as vibration,
          mechanical_and_motion_health.vibration_rms.unit as vibration_unit,
          mechanical_and_motion_health.vibration_rms.threshold_exceeded as vibration_threshold_exceeded,
          mechanical_and_motion_health.position_actual.x as position_x,
          mechanical_and_motion_health.position_actual.y as position_y,
          mechanical_and_motion_health.position_actual.z as position_z,
          mechanical_and_motion_health.position_actual.unit as position_unit,
          extrusion_and_material_feed.extruder_rotary_velocity.value as extruder_velocity,
          extrusion_and_material_feed.extruder_rotary_velocity.unit as extruder_velocity_unit,
          extrusion_and_material_feed.extruder_torque.value as extruder_torque,
          extrusion_and_material_feed.extruder_torque.unit as extruder_torque_unit,
          extrusion_and_material_feed.extruder_torque.load_pct as extruder_load_pct,
          extrusion_and_material_feed.maintenance_metrics.nozzle_accumulated_time as nozzle_accumulated_time,
          extrusion_and_material_feed.maintenance_metrics.filament_remaining_meters as filament_remaining,
          extrusion_and_material_feed.maintenance_metrics.service_interval_hours as service_interval_hours,
          status_and_operational_metrics.execution_state as execution_state,
          status_and_operational_metrics.controller_mode as controller_mode,
          status_and_operational_metrics.system_condition.level as condition_level,
          status_and_operational_metrics.system_condition.native_code as condition_code,
          status_and_operational_metrics.system_condition.description as condition_description,
          status_and_operational_metrics.overall_equipment_effectiveness.availability as availability,
          status_and_operational_metrics.overall_equipment_effectiveness.performance as performance,
          status_and_operational_metrics.overall_equipment_effectiveness.quality as quality,
          location.building_id as building_id,
          location.floor as floor,
          location.zone as zone,
          metadata.firmware_version as firmware_version,
          * as telemetry_data
        FROM 'device/+/telemetry'`,
        actions: [
          {
            dynamoDBv2: {
              roleArn: iotRuleRole.roleArn,
              putItem: {
                tableName: deviceStateTable.tableName,
              },
            },
          },
        ],
        ruleDisabled: false,
      },
    });

    new iot.CfnTopicRule(this, 'IoTRuleFirehose', {
      ruleName: `${projectName}_send_to_firehose`.replace(/-/g, '_'),
      topicRulePayload: {
        sql: "SELECT * FROM 'device/+/telemetry'",
        actions: [
          {
            firehose: {
              roleArn: iotRuleRole.roleArn,
              deliveryStreamName: telemetryFirehose.ref,
            },
          },
        ],
        ruleDisabled: false,
      },
    });

    const iotRuleAnomaly = new iot.CfnTopicRule(this, 'IoTRuleAnomaly', {
      ruleName: `${projectName}_anomaly_detection`.replace(/-/g, '_'),
      topicRulePayload: {
        sql: `SELECT * FROM 'device/+/telemetry' 
          WHERE 
            mechanical_and_motion_health.vibration_rms.threshold_exceeded = true OR
            status_and_operational_metrics.system_condition.level <> 'NORMAL' OR
            status_and_operational_metrics.execution_state = 'FAULT' OR
            (status_and_operational_metrics.overall_equipment_effectiveness.availability * 
             status_and_operational_metrics.overall_equipment_effectiveness.performance * 
             status_and_operational_metrics.overall_equipment_effectiveness.quality) < 0.85`,
        actions: [
          {
            lambda: {
              functionArn: anomalyDetectorLambda.functionArn,
            },
          },
        ],
        ruleDisabled: false,
      },
    });

    anomalyDetectorLambda.addPermission('IoTInvokePermission', {
      principal: new iam.ServicePrincipal('iot.amazonaws.com'),
      sourceAccount: cdk.Aws.ACCOUNT_ID,
      sourceArn: iotRuleAnomaly.attrArn,
    });

    new iot.CfnTopicRule(this, 'IoTRuleDiagnostics', {
      ruleName: `${projectName}_diagnostics_capture`.replace(/-/g, '_'),
      topicRulePayload: {
        sql: `SELECT 
          printer_id as device_id,
          timestamp() as timestamp,
          timestamp as device_timestamp,
          diagnosis_type,
          diagnosis_interval_seconds,
          mcu_core_temp_celsius,
          mcu_cpu_usage_percent,
          mcu_cpu_clock_mhz,
          mcu_ram_used_kb,
          mcu_ram_total_kb,
          mcu_flash_used_kb,
          mcu_flash_total_kb,
          mcu_uptime_hours,
          mcu_reset_reason,
          mcu_watchdog_triggers_count,
          mcu_loop_time_avg_microseconds,
          mcu_loop_time_max_microseconds,
          mcu_interrupt_latency_microseconds,
          x_stepper_driver_temp_celsius,
          x_stepper_current_ma,
          x_stepper_current_rms_ma,
          x_stepper_microsteps,
          x_stepper_step_count_total,
          x_stepper_missed_steps_count,
          x_stepper_stall_guard_value,
          x_stepper_pwm_duty_percent,
          y_stepper_driver_temp_celsius,
          y_stepper_current_ma,
          y_stepper_current_rms_ma,
          y_stepper_microsteps,
          y_stepper_step_count_total,
          y_stepper_missed_steps_count,
          y_stepper_stall_guard_value,
          y_stepper_pwm_duty_percent,
          z_stepper_driver_temp_celsius,
          z_stepper_current_ma,
          z_stepper_current_rms_ma,
          z_stepper_microsteps,
          z_stepper_step_count_total,
          z_stepper_missed_steps_count,
          z_stepper_stall_guard_value,
          z_stepper_pwm_duty_percent,
          extruder_stepper_driver_temp_celsius,
          extruder_stepper_current_ma,
          extruder_stepper_current_rms_ma,
          extruder_stepper_microsteps,
          extruder_stepper_step_count_total,
          extruder_stepper_missed_steps_count,
          extruder_stepper_stall_guard_value,
          extruder_stepper_pwm_duty_percent,
          nozzle_heater_pwm_percent,
          nozzle_heater_power_watts,
          nozzle_thermistor_adc_raw,
          nozzle_thermistor_resistance_ohms,
          nozzle_pid_p_term,
          nozzle_pid_i_term,
          nozzle_pid_d_term,
          nozzle_pid_output,
          bed_heater_pwm_percent,
          bed_heater_power_watts,
          bed_thermistor_adc_raw,
          bed_thermistor_resistance_ohms,
          bed_pid_p_term,
          bed_pid_i_term,
          bed_pid_d_term,
          bed_pid_output,
          chamber_thermistor_adc_raw,
          chamber_thermistor_resistance_ohms,
          psu_voltage_24v_rail,
          psu_voltage_12v_rail,
          psu_voltage_5v_rail,
          psu_voltage_3v3_rail,
          psu_current_total_amps,
          psu_current_heaters_amps,
          psu_current_motors_amps,
          psu_current_logic_amps,
          psu_temp_celsius,
          psu_fan_rpm,
          cooling_fan_hotend_rpm,
          cooling_fan_hotend_pwm_percent,
          cooling_fan_part_rpm,
          cooling_fan_part_pwm_percent,
          cooling_fan_board_rpm,
          cooling_fan_board_pwm_percent,
          error_log_entries_count,
          warning_log_entries_count,
          last_error_code,
          last_error_timestamp,
          firmware_version
        FROM 'device/+/diagnostics'`,
        actions: [
          {
            dynamoDBv2: {
              roleArn: iotRuleRole.roleArn,
              putItem: {
                tableName: diagnosticsTable.tableName,
              },
            },
          },
        ],
        ruleDisabled: false,
      },
    });

    // ============================================================================
    // CONNECT LAYER - AMAZON CONNECT (created early for Lambda env vars)
    // ============================================================================

    const connectInstance = new connect.CfnInstance(this, 'ConnectInstance', {
      identityManagementType: 'CONNECT_MANAGED',
      instanceAlias: connectInstanceAlias,
      attributes: {
        inboundCalls: true,
        outboundCalls: false,
        contactflowLogs: true,
        contactLens: false,
        autoResolveBestVoices: true,
        useCustomTtsVoices: false,
        earlyMedia: true,
      },
    });

    // ============================================================================
    // API LAYER - LAMBDA FUNCTIONS
    // ============================================================================

    const deviceApiLambda = new lambda.Function(this, 'DeviceApiLambda', {
      functionName: `${projectName}-device-api`,
      runtime: lambda.Runtime.PYTHON_3_11,
      handler: 'index.lambda_handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/device-api')),
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      role: lambdaExecutionRole,
      environment: {
        DEVICE_STATE_TABLE: deviceStateTable.tableName,
        ALERTS_TABLE: alertsTable.tableName,
      },
    });

    const diagnosticsRetrievalLambda = new lambda.Function(this, 'DiagnosticsRetrievalLambda', {
      functionName: `${projectName}-diagnostics-retrieval`,
      runtime: lambda.Runtime.PYTHON_3_11,
      handler: 'index.lambda_handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/diagnostics-retrieval')),
      timeout: cdk.Duration.seconds(90),
      memorySize: 1024,
      role: lambdaExecutionRole,
      environment: {
        DEVICE_STATE_TABLE: deviceStateTable.tableName,
        DIAGNOSTICS_TABLE: diagnosticsTable.tableName,
        DEEP_DIVES_TABLE: diagnosticsDeepDivesTable.tableName,
        ALERTS_TABLE: alertsTable.tableName,
        TELEMETRY_BUCKET: telemetryBucket.bucketName,
        ATHENA_DATABASE: glueDatabase.ref,
        ATHENA_OUTPUT_BUCKET: athenaResultsBucket.bucketName,
      },
    });

    // Command Lambda needs its own role with IoT permissions (matches old CFN)
    const commandLambdaRole = new iam.Role(this, 'CommandLambdaRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
    });

    commandLambdaRole.addToPolicy(new iam.PolicyStatement({
      actions: ['iot:Publish'],
      resources: [`arn:aws:iot:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:topic/device/*/commands`],
    }));

    const commandPublisherLambda = new lambda.Function(this, 'CommandPublisherLambda', {
      functionName: `${projectName}-command-publisher`,
      runtime: lambda.Runtime.PYTHON_3_11,
      handler: 'index.lambda_handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/command-publisher')),
      timeout: cdk.Duration.seconds(10),
      memorySize: 128,
      role: commandLambdaRole,
      environment: {
        REGION: cdk.Aws.REGION,
      },
    });

    const connectContextLambda = new lambda.Function(this, 'ConnectContextLambda', {
      functionName: `${projectName}-connect-context`,
      runtime: lambda.Runtime.PYTHON_3_11,
      handler: 'index.lambda_handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/connect-context')),
      timeout: cdk.Duration.seconds(10),
      memorySize: 128,
      role: lambdaExecutionRole,
      environment: {
        DEVICE_STATE_TABLE: deviceStateTable.tableName,
        ALERTS_TABLE: alertsTable.tableName,
      },
    });

    // ============================================================================
    // API LAYER - API GATEWAY
    // ============================================================================

    const api = new apigateway.RestApi(this, 'DeviceApi', {
      restApiName: `${projectName}-api`,
      description: 'Smart Products API',
      endpointTypes: [apigateway.EndpointType.REGIONAL],
      deployOptions: {
        stageName: environment,
      },
    });

    // Connect Chat Lambda needs its own role with Connect permissions (matches old CFN)
    const connectChatLambdaRole = new iam.Role(this, 'ConnectChatLambdaRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
    });

    connectChatLambdaRole.addToPolicy(new iam.PolicyStatement({
      actions: [
        'connect:StartChatContact',
        'connect:CreateParticipantConnection',
      ],
      resources: ['*'],
    }));

    const connectChatLambda = new lambda.Function(this, 'ConnectChatLambda', {
      functionName: `${projectName}-connect-chat`,
      runtime: lambda.Runtime.PYTHON_3_11,
      handler: 'index.lambda_handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../lambda/connect-chat')),
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      role: connectChatLambdaRole,
      environment: {
        DEVICE_STATE_TABLE: deviceStateTable.tableName,
        DIAGNOSTICS_TABLE: diagnosticsTable.tableName,
        ALERTS_TABLE: alertsTable.tableName,
        CONNECT_INSTANCE_ID: connectInstance.attrId,
        API_GATEWAY_ID: api.restApiId,
        API_STAGE: environment,
      },
    });

    // /device/{device_id} structure (matches old CFN exactly)
    const device = api.root.addResource('device');
    const deviceId = device.addResource('{device_id}');
    
    // /device/{device_id}/status
    const status = deviceId.addResource('status');
    status.addMethod('GET', new apigateway.LambdaIntegration(deviceApiLambda));
    
    // /device/{device_id}/alerts
    const alerts = deviceId.addResource('alerts');
    alerts.addMethod('GET', new apigateway.LambdaIntegration(deviceApiLambda));
    
    // /device/{device_id}/command
    const command = deviceId.addResource('command');
    command.addMethod('POST', new apigateway.LambdaIntegration(commandPublisherLambda));
    command.addMethod('OPTIONS', new apigateway.MockIntegration({
      integrationResponses: [{
        statusCode: '200',
        responseParameters: {
          'method.response.header.Access-Control-Allow-Headers': "'Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token'",
          'method.response.header.Access-Control-Allow-Methods': "'POST,OPTIONS'",
          'method.response.header.Access-Control-Allow-Origin': "'*'",
        },
      }],
      requestTemplates: {
        'application/json': '{"statusCode": 200}',
      },
    }), {
      methodResponses: [{
        statusCode: '200',
        responseParameters: {
          'method.response.header.Access-Control-Allow-Headers': true,
          'method.response.header.Access-Control-Allow-Methods': true,
          'method.response.header.Access-Control-Allow-Origin': true,
        },
      }],
    });
    
    // /device/{device_id}/diagnostics
    const diagnostics = deviceId.addResource('diagnostics');
    diagnostics.addMethod('GET', new apigateway.LambdaIntegration(diagnosticsRetrievalLambda));
    
    // /device/{device_id}/deep-dive
    const deepDive = deviceId.addResource('deep-dive');
    deepDive.addMethod('GET', new apigateway.LambdaIntegration(diagnosticsRetrievalLambda));
    deepDive.addMethod('POST', new apigateway.LambdaIntegration(diagnosticsRetrievalLambda));
    deepDive.addMethod('OPTIONS', new apigateway.MockIntegration({
      integrationResponses: [{
        statusCode: '200',
        responseParameters: {
          'method.response.header.Access-Control-Allow-Headers': "'Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token'",
          'method.response.header.Access-Control-Allow-Methods': "'GET,POST,OPTIONS'",
          'method.response.header.Access-Control-Allow-Origin': "'*'",
        },
      }],
      requestTemplates: {
        'application/json': '{"statusCode": 200}',
      },
    }), {
      methodResponses: [{
        statusCode: '200',
        responseParameters: {
          'method.response.header.Access-Control-Allow-Headers': true,
          'method.response.header.Access-Control-Allow-Methods': true,
          'method.response.header.Access-Control-Allow-Origin': true,
        },
      }],
    });
    
    // /connect/start-chat
    const connectResource = api.root.addResource('connect');
    const startChat = connectResource.addResource('start-chat');
    startChat.addMethod('POST', new apigateway.LambdaIntegration(connectChatLambda));
    startChat.addMethod('OPTIONS', new apigateway.MockIntegration({
      integrationResponses: [{
        statusCode: '200',
        responseParameters: {
          'method.response.header.Access-Control-Allow-Headers': "'Content-Type,X-Amz-Date,Authorization,X-Api-Key,X-Amz-Security-Token,X-Amz-User-Agent'",
          'method.response.header.Access-Control-Allow-Methods': "'GET,POST,PUT,DELETE,OPTIONS'",
          'method.response.header.Access-Control-Allow-Origin': "'*'",
        },
        responseTemplates: {
          'application/json': '',
        },
      }],
      passthroughBehavior: apigateway.PassthroughBehavior.WHEN_NO_MATCH,
      requestTemplates: {
        'application/json': '{"statusCode": 200}',
      },
    }), {
      methodResponses: [{
        statusCode: '200',
        responseParameters: {
          'method.response.header.Access-Control-Allow-Headers': true,
          'method.response.header.Access-Control-Allow-Methods': true,
          'method.response.header.Access-Control-Allow-Origin': true,
        },
        responseModels: {
          'application/json': apigateway.Model.EMPTY_MODEL,
        },
      }],
    });
    
    // /{proxy+} - catch-all for DeviceAPILambda
    const proxy = api.root.addResource('{proxy+}');
    proxy.addMethod('ANY', new apigateway.LambdaIntegration(deviceApiLambda));

    // ============================================================================
    // CONNECT LAYER - LAMBDA PERMISSIONS
    // ============================================================================

    connectContextLambda.grantInvoke(new iam.ServicePrincipal('connect.amazonaws.com'));
    connectChatLambda.grantInvoke(new iam.ServicePrincipal('connect.amazonaws.com'));

    // ============================================================================
    // COGNITO - USER POOL, APP CLIENT, HOSTED UI DOMAIN
    // ============================================================================

    const userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: `${projectName}-users`,
      selfSignUpEnabled: false,
      signInAliases: { email: true, username: false },
      standardAttributes: {
        email: { required: true, mutable: true },
      },
      passwordPolicy: {
        minLength: 12,
        requireDigits: true,
        requireSymbols: true,
        requireUppercase: true,
        requireLowercase: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Hosted UI domain — prefix must be globally unique, use projectName+account+region
    userPool.addDomain('UserPoolDomain', {
      cognitoDomain: {
        domainPrefix: cdk.Fn.sub('${ProjectName}-${Account}-${Region}', {
          ProjectName: projectName,
          Account: cdk.Aws.ACCOUNT_ID,
          Region: cdk.Aws.REGION,
        }),
      },
    });

    // Full Cognito Hosted UI base URL — used as VITE_COGNITO_DOMAIN env var in CodeBuild
    // Constructed with Fn.sub so there is no CloudFront token dependency
    const cognitoDomainUrl = cdk.Fn.sub(
      `https://${projectName}-\${Account}-\${Region}.auth.\${Region}.amazoncognito.com`,
      { Account: cdk.Aws.ACCOUNT_ID, Region: cdk.Aws.REGION },
    );

    // App client — callback/logout URLs start with localhost only;
    // CodeBuild post_build updates them to also include the real CloudFront URL
    const userPoolClient = userPool.addClient('WebClient', {
      userPoolClientName: `${projectName}-web`,
      generateSecret: false,
      authFlows: { userSrp: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [
          cognito.OAuthScope.OPENID,
          cognito.OAuthScope.EMAIL,
          cognito.OAuthScope.PROFILE,
        ],
        // Placeholder — CodeBuild post_build appends the real CloudFront URL
        callbackUrls: ['http://localhost:5173/'],
        logoutUrls:   ['http://localhost:5173/'],
      },
      idTokenValidity:      cdk.Duration.hours(8),
      accessTokenValidity:  cdk.Duration.hours(8),
      refreshTokenValidity: cdk.Duration.days(30),
      preventUserExistenceErrors: true,
    });

    // ============================================================================
    // UI HOSTING - S3 BUCKET (private, CloudFront OAC origin)
    // ============================================================================

    const uiBucket = new s3.Bucket(this, 'UiBucket', {
      bucketName: `${projectName}-ui-${cdk.Aws.ACCOUNT_ID}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // ============================================================================
    // UI HOSTING - CLOUDFRONT DISTRIBUTION (L1, OAC)
    // ============================================================================

    // Origin Access Control — SigV4, replaces legacy OAI
    const oac = new cf.CfnOriginAccessControl(this, 'UiOac', {
      originAccessControlConfig: {
        name: `${projectName}-ui-oac`,
        originAccessControlOriginType: 's3',
        signingBehavior: 'always',
        signingProtocol: 'sigv4',
        description: 'OAC for Smart Products UI S3 origin',
      },
    });

    // CloudFront distribution (L1 — CDK L2 does not natively support OAC)
    const uiDistribution = new cf.CfnDistribution(this, 'UiDistribution', {
      distributionConfig: {
        enabled: true,
        defaultRootObject: 'index.html',
        priceClass: 'PriceClass_100',
        httpVersion: 'http2',
        comment: `${projectName} UI`,
        origins: [
          {
            id: 'S3UiOrigin',
            domainName: uiBucket.bucketRegionalDomainName,
            // Serve assets from the /ui prefix inside the bucket
            originPath: '/ui',
            s3OriginConfig: {
              // Empty string = use OAC (not legacy OAI)
              originAccessIdentity: '',
            },
            originAccessControlId: oac.ref,
          },
        ],
        defaultCacheBehavior: {
          targetOriginId: 'S3UiOrigin',
          viewerProtocolPolicy: 'redirect-to-https',
          cachePolicyId: cf.CachePolicy.CACHING_OPTIMIZED.cachePolicyId,
          compress: true,
          allowedMethods: ['GET', 'HEAD', 'OPTIONS'],
          cachedMethods: ['GET', 'HEAD'],
        },
        // SPA client-side routing: S3 returns 403 for unknown paths via OAC
        customErrorResponses: [
          {
            errorCode: 403,
            responseCode: 200,
            responsePagePath: '/index.html',
            errorCachingMinTtl: 0,
          },
          {
            errorCode: 404,
            responseCode: 200,
            responsePagePath: '/index.html',
            errorCachingMinTtl: 0,
          },
        ],
        viewerCertificate: {
          cloudFrontDefaultCertificate: true,
        },
      },
    });

    // S3 bucket policy: only this CloudFront distribution may read ui/* objects
    uiBucket.addToResourcePolicy(new iam.PolicyStatement({
      sid: 'AllowCloudFrontOACReadUiAssets',
      effect: iam.Effect.ALLOW,
      principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
      actions: ['s3:GetObject'],
      resources: [`${uiBucket.bucketArn}/ui/*`],
      conditions: {
        StringEquals: {
          'AWS:SourceArn': cdk.Fn.join('', [
            `arn:aws:cloudfront::${cdk.Aws.ACCOUNT_ID}:distribution/`,
            uiDistribution.ref,
          ]),
        },
      },
    }));

    const cfDistributionDomain = uiDistribution.attrDomainName;
    const cfDistributionUrl = cdk.Fn.join('', ['https://', cfDistributionDomain, '/']);

    // ============================================================================
    // SSM PARAMETER — CloudFront domain (read by CodeBuild, avoids CFN token dep)
    // ============================================================================

    const cfDomainSsmParamName = `/${projectName}/cf-distribution-domain`;

    const cfDomainSsmParam = new ssm.StringParameter(this, 'CfDistributionDomainParam', {
      parameterName: cfDomainSsmParamName,
      stringValue: cfDistributionDomain,
      description: `CloudFront distribution domain for ${projectName} UI`,
    });

    // ============================================================================
    // UI BUILD - CDK S3 ASSET (frontend source → CodeBuild input)
    // ============================================================================

    // The CDK S3 Asset zips source/frontend/ at synth time and uploads it to the
    // CDK bootstrap asset bucket. CodeBuild uses it as the build source.
    const frontendAsset = new s3assets.Asset(this, 'FrontendAsset', {
      path: path.join(__dirname, '../../../source/frontend'),
    });

    // ============================================================================
    // UI BUILD - CODEBUILD IAM ROLE
    // ============================================================================

    const uiBuildRole = new iam.Role(this, 'UiBuildRole', {
      assumedBy: new iam.ServicePrincipal('codebuild.amazonaws.com'),
    });

    // CloudWatch Logs
    uiBuildRole.addToPolicy(new iam.PolicyStatement({
      actions: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
      resources: ['*'],
    }));

    // Read frontend source from CDK asset bucket
    uiBuildRole.addToPolicy(new iam.PolicyStatement({
      actions: ['s3:GetObject', 's3:GetObjectVersion', 's3:ListBucket'],
      resources: [
        frontendAsset.bucket.bucketArn,
        `${frontendAsset.bucket.bucketArn}/*`,
      ],
    }));

    // Write built assets to UI bucket
    uiBuildRole.addToPolicy(new iam.PolicyStatement({
      actions: ['s3:PutObject', 's3:DeleteObject', 's3:ListBucket'],
      resources: [uiBucket.bucketArn, `${uiBucket.bucketArn}/ui/*`],
    }));

    // Read CloudFront domain from SSM at build time (plain param name, no token dep)
    uiBuildRole.addToPolicy(new iam.PolicyStatement({
      actions: ['ssm:GetParameter'],
      resources: [
        `arn:aws:ssm:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:parameter${cfDomainSsmParamName}`,
      ],
    }));

    // Update Cognito callback/logout URLs in post_build with the real CF URL
    uiBuildRole.addToPolicy(new iam.PolicyStatement({
      actions: ['cognito-idp:UpdateUserPoolClient', 'cognito-idp:DescribeUserPoolClient'],
      resources: [userPool.userPoolArn],
    }));

    // Look up Connect contact flow ID at build time via AWS CLI
    uiBuildRole.addToPolicy(new iam.PolicyStatement({
      actions: ['connect:ListContactFlows'],
      resources: ['*'],
    }));

    // ============================================================================
    // UI BUILD - CODEBUILD PROJECT
    // ============================================================================

    const uiBuildProject = new codebuild.Project(this, 'UiBuildProject', {
      projectName: `${projectName}-ui-build`,
      role: uiBuildRole,
      environment: {
        buildImage: codebuild.LinuxBuildImage.AMAZON_LINUX_2_5,
        computeType: codebuild.ComputeType.SMALL,
        environmentVariables: {
          // All static values — no CloudFront token dependency
          VITE_REGION:                    { value: cdk.Aws.REGION },
          VITE_API_GATEWAY_URL:           { value: api.url },
          VITE_CONNECT_INSTANCE_ID:       { value: connectInstance.attrId },
          // VITE_CONNECT_CONTACT_FLOW_ID is resolved at build time via AWS CLI in pre_build
          VITE_COGNITO_DOMAIN:            { value: cognitoDomainUrl },
          VITE_COGNITO_CLIENT_ID:         { value: userPoolClient.userPoolClientId },
          // CloudFront domain fetched from SSM at pre_build (no CFN token dep)
          CF_DOMAIN_SSM_PARAM:            { value: cfDomainSsmParamName },
          UI_BUCKET:                { value: uiBucket.bucketName },
          COGNITO_USER_POOL_ID:     { value: userPool.userPoolId },
          COGNITO_CLIENT_ID:        { value: userPoolClient.userPoolClientId },
          DEPLOY_REGION:            { value: cdk.Aws.REGION },
        },
      },
      // Source: the CDK S3 asset (frontend source zip)
      source: codebuild.Source.s3({
        bucket: frontendAsset.bucket,
        path: frontendAsset.s3ObjectKey,
      }),
      buildSpec: codebuild.BuildSpec.fromObject({
        version: '0.2',
        phases: {
          install: {
            'runtime-versions': { nodejs: '20' },
            commands: [
              'npm install',
            ],
          },
          pre_build: {
            commands: [
              // Fetch CloudFront domain from SSM — guaranteed available (CR depends on SSM param)
              'CF_DOMAIN=$(aws ssm get-parameter --name "$CF_DOMAIN_SSM_PARAM" --region "$DEPLOY_REGION" --query "Parameter.Value" --output text)',
              'export VITE_COGNITO_REDIRECT_URI="https://$CF_DOMAIN/"',
              'echo "CloudFront redirect URI: $VITE_COGNITO_REDIRECT_URI"',
              // Look up the Connect contact flow ID at build time — no custom resource needed
              'export VITE_CONNECT_CONTACT_FLOW_ID=$(aws connect list-contact-flows --instance-id "$VITE_CONNECT_INSTANCE_ID" --contact-flow-types CONTACT_FLOW --region "$DEPLOY_REGION" --query "ContactFlowSummaryList[?Name==\'Sample inbound flow (first contact experience)\'].Id | [0]" --output text)',
              'echo "Contact flow ID: $VITE_CONNECT_CONTACT_FLOW_ID"',
            ],
          },
          build: {
            commands: [
              // Write all VITE_* env vars to .env.production — Vite substitutes them at build time
              'echo "VITE_REGION=$VITE_REGION"                                         > .env.production',
              'echo "VITE_API_GATEWAY_URL=$VITE_API_GATEWAY_URL"                      >> .env.production',
              'echo "VITE_CONNECT_INSTANCE_ID=$VITE_CONNECT_INSTANCE_ID"              >> .env.production',
              'echo "VITE_CONNECT_CONTACT_FLOW_ID=$VITE_CONNECT_CONTACT_FLOW_ID"      >> .env.production',
              'echo "VITE_COGNITO_DOMAIN=$VITE_COGNITO_DOMAIN"                        >> .env.production',
              'echo "VITE_COGNITO_CLIENT_ID=$VITE_COGNITO_CLIENT_ID"                  >> .env.production',
              'echo "VITE_COGNITO_REDIRECT_URI=$VITE_COGNITO_REDIRECT_URI"            >> .env.production',
              'npm run build',
            ],
          },
          post_build: {
            commands: [
              // Sync built assets to the UI S3 bucket
              'aws s3 sync dist/ s3://$UI_BUCKET/ui/ --delete --cache-control "max-age=31536000,immutable"',
              'aws s3 cp dist/index.html s3://$UI_BUCKET/ui/index.html --cache-control "no-cache, no-store, must-revalidate"',
              // Update Cognito app client with BOTH localhost and CloudFront callback/logout URLs
              'CF_URL="https://$CF_DOMAIN/"',
              'aws cognito-idp update-user-pool-client --user-pool-id "$COGNITO_USER_POOL_ID" --client-id "$COGNITO_CLIENT_ID" --callback-urls "http://localhost:5173/" "$CF_URL" --logout-urls "http://localhost:5173/" "$CF_URL" --allowed-o-auth-flows "code" --allowed-o-auth-scopes "openid" "email" "profile" --allowed-o-auth-flows-user-pool-client --supported-identity-providers "COGNITO" --region "$DEPLOY_REGION"',
              'echo "Cognito callback URLs updated → $CF_URL"',
            ],
          },
        },
        cache: { paths: ['node_modules/**/*'] },
      }),
      timeout: cdk.Duration.minutes(20),
      cache: codebuild.Cache.local(codebuild.LocalCacheMode.CUSTOM),
    });

    // ============================================================================
    // UI BUILD - CUSTOM RESOURCE TRIGGER (onEvent + isComplete pattern)
    // ============================================================================

    // onEvent Lambda — starts the CodeBuild build on Create/Update
    const uiBuildOnEventFn = new lambda.Function(this, 'UiBuildOnEventFn', {
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'index.handler',
      timeout: cdk.Duration.minutes(2),
      code: lambda.Code.fromInline(`
import boto3, json

def handler(event, context):
    print(json.dumps(event))
    request_type = event.get('RequestType', '')
    physical_id  = event.get('PhysicalResourceId', 'noop')

    if request_type == 'Delete':
        return {'PhysicalResourceId': physical_id}

    if request_type in ('Create', 'Update'):
        project = event['ResourceProperties']['ProjectName']
        cb = boto3.client('codebuild')
        resp = cb.start_build(projectName=project)
        build_id = resp['build']['id']
        print(f"Started build: {build_id}")
        return {'PhysicalResourceId': build_id, 'Data': {'BuildId': build_id}}

    return {'PhysicalResourceId': physical_id}
`),
    });

    uiBuildOnEventFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['codebuild:StartBuild'],
      resources: [uiBuildProject.projectArn],
    }));

    // isComplete Lambda — polls CodeBuild until the build finishes or fails
    // Build failures are treated as non-fatal so a broken UI build never rolls back the stack
    const uiBuildIsCompleteFn = new lambda.Function(this, 'UiBuildIsCompleteFn', {
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'index.handler',
      timeout: cdk.Duration.minutes(2),
      code: lambda.Code.fromInline(`
import boto3, json

def handler(event, context):
    print(json.dumps(event))
    build_id = event.get('PhysicalResourceId', '')

    if not build_id or build_id == 'noop':
        return {'IsComplete': True}

    cb = boto3.client('codebuild')
    resp = cb.batch_get_builds(ids=[build_id])
    builds = resp.get('builds', [])
    if not builds:
        return {'IsComplete': False}

    build  = builds[0]
    status = build.get('buildStatus', 'IN_PROGRESS')
    phase  = build.get('currentPhase', 'UNKNOWN')
    print(f"Build {build_id}: status={status}, phase={phase}")

    if status == 'SUCCEEDED':
        return {'IsComplete': True, 'Data': {'BuildId': build_id, 'Status': status}}

    if status in ('FAILED', 'FAULT', 'STOPPED', 'TIMED_OUT'):
        print(f"WARNING: UI CodeBuild build {build_id} ended with status {status}. "
              "Marking deployment complete to avoid stack rollback. "
              "Check the CodeBuild logs and re-trigger manually if needed.")
        return {'IsComplete': True, 'Data': {'BuildId': build_id, 'Status': status}}

    return {'IsComplete': False}
`),
    });

    uiBuildIsCompleteFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['codebuild:BatchGetBuilds'],
      resources: [uiBuildProject.projectArn],
    }));

    // Provider — separate onEvent / isComplete handlers (CDK Provider framework contract)
    const uiBuildProvider = new Provider(this, 'UiBuildProvider', {
      onEventHandler:    uiBuildOnEventFn,
      isCompleteHandler: uiBuildIsCompleteFn,
      queryInterval:     cdk.Duration.minutes(1),  // poll every 60 s
      totalTimeout:      cdk.Duration.minutes(30), // max wait > CodeBuild 20 min timeout
    });

    // Custom Resource — fires after CloudFront + SSM param are fully provisioned.
    // BuildVersion is fingerprinted from the frontend source directory so that
    // any source change automatically re-triggers the build on the next deploy.
    const uiBuildTrigger = new cdk.CustomResource(this, 'UiBuildTrigger', {
      serviceToken: uiBuildProvider.serviceToken,
      properties: {
        ProjectName: uiBuildProject.projectName,
        // S3 object key of the CDK asset changes whenever source files change
        BuildVersion: frontendAsset.s3ObjectKey,
      },
    });

    // Explicit dependency: CustomResource waits for SSM param (which depends on CloudFront)
    uiBuildTrigger.node.addDependency(cfDomainSsmParam);

    // ============================================================================
    // STACK OUTPUTS
    // ============================================================================

    new cdk.CfnOutput(this, 'ApiEndpoint', {
      value: api.url,
      description: 'API Gateway endpoint URL',
    });

    new cdk.CfnOutput(this, 'IoTEndpoint', {
      value: `${cdk.Aws.ACCOUNT_ID}.iot.${cdk.Aws.REGION}.amazonaws.com`,
      description: 'AWS IoT Core endpoint',
    });

    new cdk.CfnOutput(this, 'IoTPolicyName', {
      value: iotPolicy.ref,
      description: 'IoT Policy name for devices',
    });

    new cdk.CfnOutput(this, 'IoTRoleAliasOutput', {
      exportName: 'IoTRoleAlias',
      value: iotRoleAlias.ref,
      description: 'IoT Role Alias name for device credential provider',
    });

    new cdk.CfnOutput(this, 'IoTCredProviderRoleArn', {
      value: iotCredProviderRole.roleArn,
      description: 'IAM Role ARN assumed by devices via IoT credential provider',
    });

    new cdk.CfnOutput(this, 'ConnectInstanceId', {
      value: connectInstance.attrId,
      description: 'Amazon Connect instance ID',
    });

    new cdk.CfnOutput(this, 'ConnectInstanceArn', {
      value: connectInstance.attrArn,
      description: 'Amazon Connect instance ARN',
    });

    new cdk.CfnOutput(this, 'CloudFrontUrl', {
      value: cfDistributionUrl,
      description: 'CloudFront URL for the Smart Products UI',
    });

    new cdk.CfnOutput(this, 'CognitoUserPoolId', {
      value: userPool.userPoolId,
      description: 'Cognito User Pool ID',
    });

    new cdk.CfnOutput(this, 'CognitoClientId', {
      value: userPoolClient.userPoolClientId,
      description: 'Cognito App Client ID',
    });

    new cdk.CfnOutput(this, 'CognitoDomain', {
      value: cognitoDomainUrl,
      description: 'Cognito Hosted UI base URL',
    });
  }
}
