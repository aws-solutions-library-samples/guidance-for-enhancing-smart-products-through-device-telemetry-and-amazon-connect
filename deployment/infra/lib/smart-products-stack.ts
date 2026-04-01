import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as s3 from 'aws-cdk-lib/aws-s3';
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

    new cdk.CfnOutput(this, 'ConnectInstanceId', {
      value: connectInstance.attrId,
      description: 'Amazon Connect instance ID',
    });

    new cdk.CfnOutput(this, 'ConnectInstanceArn', {
      value: connectInstance.attrArn,
      description: 'Amazon Connect instance ARN',
    });
  }
}
