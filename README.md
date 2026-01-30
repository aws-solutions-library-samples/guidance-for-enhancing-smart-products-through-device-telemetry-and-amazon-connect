Guidance for Smart Products and Telemetry Driven "X" on AWS
===========================================================

This reference architecture demonstrates how manufacturers can transform traditional products into intelligent, connected services using AWS IoT Core and Amazon Connect. Using simulated FDM 3D printers as an example, the solution monitors industrial equipment in real-time across multiple facilities, detects performance anomalies before they become failures, provides customer support agents with complete device context during support calls, and enables proactive maintenance with data-driven decision making.


| ![Artwork by Stability AI](source/frontend/src/img/prnt-img1.png) | ![Artwork by Stability AI](source/frontend/src/img/prnt-img2.png) | ![Artwork by Stability AI](source/frontend/src/img/prnt-img3.jpeg) |
|:---:|:---:|:---:|


## Table of Contents

### Required

1. [Overview](#overview)
    - [Cost](#cost)
2. [Prerequisites](#prerequisites)
    - [Operating System](#operating-system)
3. [Deployment Steps](#deployment-steps)
4. [Deployment Validation](#deployment-validation)
5. [Running the Guidance](#running-the-guidance)
6. [Next Steps](#next-steps)
7. [Cleanup](#cleanup)
8. [Notices](#notices)

### Optional

9. [FAQ, known issues, additional considerations, and limitations](#faq-known-issues-additional-considerations-and-limitations)
10. [Appendix A: Architecture Overview](#appendix-a-architecture-overview)
11. [Appendix B: Data Schemas](#appendix-b-data-schemas)
12. [Appendix C: Project Structure](#appendix-c-project-structure)

## Overview

The solution leverages AWS IoT Core, Amazon Connect, DynamoDB, S3, Kinesis Firehose, Lambda, API Gateway, and Athena to enable use cases including manufacturing equipment monitoring, predictive maintenance, connected product support, and telemetry analytics.

This demo uses two simulated industrial **FDM (Fused Deposition Modeling) 3D printers**: **FDM-PRNT-001** (Facility A, Floor 1) and **FDM-PRNT-002** (Facility A, Floor 2). These represent any connected industrial equipment—from CNC machines to robotic arms to manufacturing lines.

Rather than physical devices, Python-based simulators generate realistic operational data using an **MTConnect-inspired schema** (the manufacturing industry standard for machine tool data). The telemetry includes thermal data (nozzle 245°C, bed 110°C), mechanical health (axis loads, 0.04G vibration), extrusion metrics (45 RPM velocity, 65% torque), and performance indicators (95% OEE).

The simulator supports four operational scenarios: **Normal Operation** (baseline 95% OEE), **Performance Degradation** (early warnings with thermal drift), **Critical Failure** (emergency shutdown from thermal runaway), and **Recovery Mode** (gradual return to normal). In real manufacturing environments where downtime costs $5,000-50,000 per hour, this architecture enables continuous monitoring, predictive alerts, remote diagnostics, and data-driven optimization.

### Cost

You are responsible for the cost of the AWS services used while running this Guidance. As of January 2026, the cost for running this Guidance with the default settings in the US West (Oregon) region is approximately $113-325 per month for processing two devices with 30-second telemetry intervals.

We recommend creating a [Budget](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html) through [AWS Cost Explorer](https://aws.amazon.com/aws-cost-management/aws-cost-explorer/) to help manage costs. Prices are subject to change. For full details, refer to the pricing webpage for each AWS service used in this Guidance.

#### Sample Cost Table

The following table provides a sample cost breakdown for deploying this Guidance with the default parameters in the US West (Oregon) Region for one month with two devices sending telemetry every 30 seconds:

| AWS service | Dimensions | Cost [USD] |
| ----------- | ------------ | ------------ |
| AWS IoT Core | Messages, rules, device registry | $5.00 |
| Amazon DynamoDB | On-demand, ~10K reads/writes per day | $2.00 - $5.00 |
| Amazon S3 + Amazon Athena | 100GB storage, 10GB scanned per month | $3.00 - $7.00 |
| Amazon Kinesis Data Firehose | Data ingestion and transformation | $1.00 - $2.00 |
| AWS Lambda | API calls, data transformations, anomaly detection | $1.00 - $3.00 |
| Amazon API Gateway | REST API requests | $1.00 |
| Amazon Connect | Customer support (depends on usage) | $100.00 - $300.00 |
| **Total** | | **$113.00 - $325.00 per month** |

**Cost Optimization Tips:**
- Increase telemetry interval (30s → 60s) to reduce messages and storage
- Use S3 lifecycle policies (move to Glacier after 90 days) to reduce storage costs
- Enable DynamoDB auto-scaling to optimize read/write capacity
- Partition Athena queries efficiently to reduce data scanned
- Delete the stack when not in use to avoid ongoing charges

## Prerequisites

### Operating System

These deployment instructions are optimized to best work on **macOS** and **Linux**. Deployment on Windows may require additional steps. The solution is compatible with Amazon Linux 2 and Amazon Linux 2023 AMI for cloud-based deployments.

Before starting, ensure you have the following installed:

**Required Tools:**

1. **AWS CLI** - Configured with credentials
   ```bash
   aws configure
   # Verify installation
   aws --version
   ```

2. **Python 3.9+** - For running device simulators
   ```bash
   python3 --version
   ```

3. **uv** - Fast Python package installer
   ```bash
   # Install uv (macOS/Linux)
   curl -LsSf https://astral.sh/uv/install.sh | sh
   # Verify installation
   uv --version
   ```

4. **Node.js 18+** - For frontend development
   ```bash
   node --version
   npm --version
   ```

5. **AWS CDK CLI** - For infrastructure deployment
   ```bash
   npm install -g aws-cdk
   # Verify installation
   cdk --version
   ```

### AWS Account Requirements

- AWS Account with administrative access
- Ability to create IAM roles and policies
- Permissions to deploy AWS IoT Core, DynamoDB, S3, Lambda, API Gateway, Amazon Connect, Kinesis Firehose, AWS Glue, and Amazon Athena resources
- Valid email address for SNS alert notifications

### AWS CDK Bootstrap

This Guidance uses AWS CDK for infrastructure deployment. If you are using AWS CDK for the first time in your AWS account and region, you must bootstrap your environment:

```bash
# Set your AWS region
export AWS_REGION=us-west-2

# Bootstrap CDK (replace <ACCOUNT_ID> with your AWS account ID)
cdk bootstrap aws://<ACCOUNT_ID>/$AWS_REGION
```

### Service Limits

This Guidance operates within standard AWS service limits. However, if you plan to scale beyond two devices or significantly increase the telemetry frequency, you may need to request service quota increases for:

- AWS IoT Core: Messages per second
- Amazon DynamoDB: Read/write capacity units (if using provisioned capacity)
- AWS Lambda: Concurrent executions

### Supported Regions

This Guidance can be deployed in any AWS region that supports all the required services (AWS IoT Core, Amazon Connect, DynamoDB, S3, Lambda, API Gateway, Kinesis Firehose, AWS Glue, and Athena). The default region is **US West (Oregon) - us-west-2**.

To deploy in a different region, set the AWS_REGION environment variable:

```bash
export AWS_REGION=us-east-1
```

## Deployment Steps

**Total Time**: 15-20 minutes to fully operational demo

### Step 1: Clone the Repository

```bash
git clone https://github.com/aws-solutions-library-samples/guidance-for-smart-products-and-telemetry-driven-x-on-aws.git
cd guidance-for-smart-products-and-telemetry-driven-x-on-aws
```

### Step 2: Set AWS Region

Export your preferred AWS region (default is us-west-2):

```bash
export AWS_REGION=us-west-2
echo $AWS_REGION
```

All commands below will use this region. If you use a different region, update accordingly.

### Step 3: Deploy Infrastructure (10-15 min)

Deploy the complete AWS infrastructure using AWS CDK:

```bash
cd deployment/infra

# Install dependencies
npm install

# Set your admin email for SNS alerts
export ADMIN_EMAIL="your-email@example.com"

# Deploy the stack
cdk deploy --context adminEmail=$ADMIN_EMAIL --context connectInstanceAlias="smart-products-demo"
```

**What gets deployed:**
- AWS IoT Core (MQTT broker, device registry, rules)
- DynamoDB tables (device-state, alerts, diagnostics, deep-dives)
- S3 buckets (telemetry data lake, Athena results)
- AWS Glue database and table (schema for Parquet data)
- Amazon Kinesis Data Firehose (streaming ETL pipeline)
- AWS Lambda functions (API, anomaly detection, data transformation, Connect integration)
- Amazon API Gateway (REST API for frontend)
- Amazon Connect instance (customer support)
- Amazon SNS topic (email alerts)

**Configuration:**
- Admin email address (for SNS alerts) - passed via context or environment variable
- Connect instance alias (e.g., "smart-products-demo") - passed via context

**Wait for**: Deployment to complete (CDK will show progress in terminal). This typically takes 10-15 minutes.

### Step 4: Bootstrap IoT Devices (2 min)

Create AWS IoT things and X.509 certificates for each device:

```bash
cd ../bootstrap
chmod +x bootstrap-iot-thing.sh

# Bootstrap first device
./bootstrap-iot-thing.sh FDM-PRNT-001

# Bootstrap second device
./bootstrap-iot-thing.sh FDM-PRNT-002
```

**What this does:**
- Creates IoT Thing in AWS
- Generates certificate and private key
- Attaches IoT policy for pub/sub permissions
- Saves certificates to `device-simulator/certs/FDM-PRNT-XXX/`

### Step 5: Run Device Simulators (2 min)

Start the Python simulators to begin sending telemetry.

```bash
cd ../source/device-simulator
```

**Terminal 1 - Device 1:**
```bash
uv run black simulator.py && uv run simulator.py --device-id FDM-PRNT-001
```

**Terminal 2 - Device 2:**
```bash
uv run simulator.py --device-id FDM-PRNT-002
```

The simulators will start publishing telemetry data every 30 seconds to AWS IoT Core.

## Deployment Validation

### Verify IoT Thing Creation

Verify that IoT Things were created successfully:

```bash
# Verify certificates were generated
ls -la source/device-simulator/certs/FDM-PRNT-001/
# Should see: certificate.pem.crt, private.pem.key, public.pem.key, AmazonRootCA1.pem

# Verify IoT Thing was created in AWS
aws iot describe-thing --thing-name FDM-PRNT-001 --region $AWS_REGION
```

### Check IoT Core Message Flow

1. Open the AWS Console and navigate to **IoT Core → Test → MQTT test client**
2. Subscribe to the topic: `device/+/telemetry`
3. You should see messages from both devices (FDM-PRNT-001 and FDM-PRNT-002)

Alternatively, use the AWS CLI to check recent shadow updates:

```bash
aws iot-data get-thing-shadow --thing-name FDM-PRNT-001 --region $AWS_REGION /dev/stdout
```

### Verify DynamoDB Data

Check that telemetry data is being written to DynamoDB:

```bash
aws dynamodb scan \
  --table-name smart-products-telemetry-x-device-state \
  --region $AWS_REGION \
  --max-items 5
```

You should see recent device state records with timestamps.

### Check S3 Data Lake (after 5-10 min)

Verify that data is being written to S3 in Parquet format:

```bash
# Get your AWS account ID
AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)

# List S3 bucket contents
BUCKET="smart-products-telemetry-x-telemetry-${AWS_ACCOUNT_ID}"
aws s3 ls s3://${BUCKET}/raw/ --recursive
```

**Note**: It may take 5-10 minutes for the first files to appear due to Kinesis Firehose buffering.

### Verify CloudFormation Stack

```bash
aws cloudformation describe-stacks \
  --stack-name SmartProductsTelemetryXStack \
  --region $AWS_REGION \
  --query "Stacks[0].StackStatus"
```

Expected output: `"CREATE_COMPLETE"`

## Running the Guidance

### Step 1: Get CloudFormation Outputs

Get all required configuration values from your deployed stack:

```bash
# Get API Gateway URL
API_URL=$(aws cloudformation describe-stacks \
  --stack-name SmartProductsTelemetryXStack \
  --region $AWS_REGION \
  --query "Stacks[0].Outputs[?OutputKey=='ApiEndpoint'].OutputValue" \
  --output text)

# Get Connect Instance ID
CONNECT_INSTANCE_ID=$(aws cloudformation describe-stacks \
  --stack-name SmartProductsTelemetryXStack \
  --region $AWS_REGION \
  --query "Stacks[0].Outputs[?OutputKey=='ConnectInstanceId'].OutputValue" \
  --output text)

echo "API Gateway URL: $API_URL"
echo "Connect Instance ID: $CONNECT_INSTANCE_ID"
echo "Connect Console: https://${AWS_REGION}.console.aws.amazon.com/connect/v2/app/instances/${CONNECT_INSTANCE_ID}"
```

### Step 2: Configure Amazon Connect

Open the Connect Console URL from above and log in (you may need to create an admin user first).

**Enable Chat:**
1. In Amazon Connect console, go to **Channels → Chat**
2. Click **"Enable chat"**
3. Accept default settings

**Create Contact Flow:**
1. Go to **Routing → Contact flows**
2. Click **"Create contact flow"**
3. Name it: `Smart Products Support`
4. Add these blocks in order:
   - Drag **"Set working queue"** → Select "BasicQueue"
   - Drag **"Transfer to queue"** → Connect to the set working queue block
5. Connect **Entry point** → **Set working queue** → **Transfer to queue**
6. Click **"Save"** then **"Publish"**

**Alternative:** Use the "Sample inbound flow (first contact experience)" if available

**Get Contact Flow ID:**

In the contact flow page, look at the URL or ARN:
```
arn:aws:connect:us-west-2:123456789:instance/abc-123/contact-flow/FLOW-ID-HERE
```

Copy the **FLOW-ID-HERE** part (format: `12345678-1234-1234-1234-123456789abc`)

Or use CLI:
```bash
aws connect list-contact-flows \
  --instance-id $CONNECT_INSTANCE_ID \
  --region $AWS_REGION \
  --query "ContactFlowSummaryList[?Name=='Smart Products Support'].Id" \
  --output text
```

### Step 3: Configure Frontend

```bash
cd ../source/frontend

# Create config.js from template
cp src/config.js.template src/config.js
```

Now edit `source/frontend/src/config.js` and update all values:

```javascript
export const AWS_CONFIG = {
  region: '<YOUR_AWS_REGION>', // e.g., 'us-west-2'
  
  // Paste API Gateway URL from Step 1
  apiGatewayUrl: 'https://abc123.execute-api.us-west-2.amazonaws.com/prod',

  // Paste Connect Instance ID from Step 1
  connectInstanceId: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  
  // Paste Contact Flow ID from Step 2
  connectContactFlowId: '12345678-1234-1234-1234-123456789abc',
};
```

### Step 4: Launch Frontend

```bash
npm install
npm run dev
```

**Open browser:** http://localhost:5173

✅ **You should see:**
- Dashboard with 2 device cards
- Real-time metrics updating every 30 seconds
- Device status indicators (green for normal operation)
- Click a device for detailed view
- "Contact Support" button (test in next steps)

### Step 5: Test Operational Scenarios

In the device detail page, try the scenario buttons:

**1. Normal Operation:**
- Baseline operational state
- 95% OEE (Overall Equipment Effectiveness)
- All metrics within normal ranges
- Status indicator: Green

**2. Performance Degradation:**
- Click **"Performance Degradation"** button in the UI
- Watch status turn yellow
- Efficiency drops to 85-90%
- Vibration increases
- Temperature drift observed
- Alerts generated and visible in the UI

**3. Critical Failure:**
- Click **"Critical Failure"** button in the UI
- Status turns red
- Multiple critical alerts
- Thermal runaway or mechanical failure simulation
- SNS email notification sent to configured email address

**4. Recovery:**
- Click **"Normal Operation"** or **"Recovery"** button in the UI
- Gradual return to healthy state
- Metrics stabilize over time
- Alerts clear
- Status returns to green

### Step 6: Enable Diagnostics Mode

**What is Diagnostics Mode?**
- Enables deep hardware and firmware diagnostics collection
- Data published every 5 seconds (vs normal 30-second telemetry)
- Captures detailed metrics:
  - **MCU Core**: Temperature, CPU usage, RAM/Flash utilization, uptime
  - **Stepper Motors** (X, Y, Z, Extruder): Temperature, current draw, step counts, missed steps
  - **Heater Control**: PWM duty cycles, power consumption, PID parameters
  - **Power Supply**: Multi-rail voltage monitoring, current consumption
  - **Cooling Systems**: Fan speeds (RPM), PWM duty cycles
  - **Communication Buses**: UART, I2C, SPI statistics
  - **Motion Control**: Queue usage, G-code commands processed

**How to Enable:**
1. In device detail page, locate the **"Diagnostics"** toggle switch (top right)
2. Click to enable (switch turns green)
3. Banner confirms diagnostics started
4. Data begins collecting immediately at 5-second intervals
5. Diagnostics **automatically stops after 5 minutes** to prevent excessive data storage

**Note:** You must enable diagnostics before generating deep-dive reports.

### Step 7: Generate Deep Dive Report

**Requirements:**
- Diagnostics must be enabled for at least **3 minutes**
- The "Trigger Deep-Dive" button becomes available after 3 minutes

**What is a Deep Dive Report?**
A comprehensive HTML report combining telemetry and diagnostics data with statistical analysis and interactive Plotly visualizations:

1. **Distribution Analysis**
   - Box plots: Temperature, axis loads, vibration
   - Violin plots: OEE components (Availability, Performance, Quality)

2. **Frequency Analysis**
   - Histograms: Temperature, vibration, load distributions

3. **Correlation Analysis**
   - Scatter plots: Temperature vs vibration, axis load relationships, OEE vs system condition, MCU temp vs CPU usage

4. **Time Series Analysis**
   - Temperature trends with alarm annotations
   - Vibration analysis over time
   - OEE metrics evolution
   - Axis loads and extruder performance

5. **Correlation Matrix**
   - Heatmap showing metric relationships

6. **Diagnostics Deep Analysis**
   - MCU health dashboard (temperature, CPU, RAM)
   - Stepper motor driver temperatures
   - Power supply system analysis
   - Heater control performance
   - Cooling system performance
   - System load & error analysis
   - Stepper performance (steps vs missed steps)

7. **Alarm Timeline**
   - Alarm events mapped to OEE values with color-coded severity

8. **Alarm Events List**
   - Detailed chronological list of all alarms

**How to Generate:**
1. Wait for 3 minutes after enabling diagnostics
2. Click **"Trigger Deep-Dive"** button in the purple banner
3. Wait 10-30 seconds for report generation
4. Click the generated link to view the HTML report in a new tab
5. Report is stored in S3 with a **7-day presigned URL**

**Example API Request:**
```bash
# Generate new report
curl -X POST ${API_URL}/device/FDM-PRNT-001/deep-dive
```

**Response:**
```json
{
  "report_id": "uuid-here",
  "device_id": "FDM-PRNT-001",
  "presigned_url": "https://...",
  "expires_at": "2026-02-06T10:30:00Z",
  "diagnostics_count": 600,
  "telemetry_count": 1234,
  "alarm_count": 15
}
```

### Step 8: View Past Deep Dive Reports

**List All Reports for a Device:**
```bash
# Get list of up to 20 most recent reports
curl ${API_URL}/device/FDM-PRNT-001/deep-dive
```

**Response:**
```json
[
  {
    "report_id": "uuid-1",
    "device_id": "FDM-PRNT-001",
    "created_timestamp": 1738234800,
    "presigned_url": "https://...",
    "expiration_timestamp": 1738839600,
    "s3_bucket": "smart-products-telemetry-x-telemetry-123456",
    "s3_key": "deep-dives/FDM-PRNT-001/uuid-1.html",
    "report_type": "DEEP_DIVE",
    "diagnostics_count": 600,
    "telemetry_count": 1234,
    "alarm_count": 15
  }
]
```

**Tip:** Generate multiple reports during different operational scenarios (normal, degraded, failure, recovery) to compare system behavior.

### Step 9: Start Amazon Connect Chat Session

**What is Amazon Connect Chat Integration?**
The solution demonstrates how customer support agents can receive complete device context when a user initiates a support chat. This enables context-aware support where agents have immediate access to:
- Current device operational state
- Real-time metrics (temperature, OEE, vibration, etc.)
- Active alerts and warnings
- Device location and firmware version
- Recent diagnostics data (if available)

**Step 9.1: Access Amazon Connect Agent Workspace**

To receive and handle chat requests, you need to log in as an agent:

1. **Open Amazon Connect Console**
   - Navigate to the Connect console URL from Step 1
   - Click on `smart-products-demo` Instance
   
2. **Click "Log in for emergency access"**
   - In the Amazon Connect instance dashboard, locate the **"Log in for emergency access"** button
   - This allows you to access the agent workspace without creating a separate agent user
   - You'll be logged in as an administrator with agent capabilities
   - Select `Connect Workspace` → `Agent Workspace`

3. **Agent Workspace Opens**
   - A new tab opens with the Amazon Connect Contact Control Panel (CCP)
   - Set your status to **"Available"** in the top-right corner
   - You're now ready to receive chat contacts

**Step 9.2: Initiate Chat from Device Detail Page**

1. **Navigate to Device Detail Page**
   - From the dashboard at http://localhost:5173, click on a device card (e.g., FDM-PRNT-001)
   - This opens the detailed view with real-time metrics

2. **Click "Contact Support" Button**
   - Locate the **"Contact Support"** button in the top-right corner (next to the refresh button)
   - Button includes a message icon

3. **Chat Lambda Invocation**
   - When clicked, the frontend calls the Connect Chat Lambda via API Gateway
   - **Complete device context is sent**, including:
     - All current telemetry data (temperatures, loads, vibration, OEE)
     - Active alerts with severity levels
     - Device metadata (location, firmware version)
     - Operational state and system condition

**Step 9.3: View Chat in Agent Workspace**

In the Amazon Connect agent workspace (CCP):
- You'll receive a new chat notification
- Accept the chat request
- **Device context is available** in the chat metadata
- You can view all device information that was sent with the chat request

**What Happens Behind the Scenes:**

1. **Context Preparation**: Frontend collects complete device state
2. **Lambda Invocation**: Connect Chat Lambda is called with device context
3. **Context Storage**: Device context is stored in DynamoDB for agent access
4. **Session Creation**: Amazon Connect chat session is initialized
5. **Agent Notification**: Support agents receive chat with pre-loaded device information
6. **Context Retrieval**: Agent can access device context via Connect Context Lambda

**Use Cases:**
- **Troubleshooting**: Agent sees active alerts before customer explains the issue
- **Proactive Support**: High vibration detected → agent suggests maintenance
- **Warranty Claims**: Complete device history including firmware version available
- **Remote Diagnostics**: Agent can request deep-dive reports during the chat

---

![Demo Flow](assets/flow.gif)

---

## Next Steps

After successfully deploying and testing the Guidance, consider these enhancements:

1. **Scale to More Devices**: Bootstrap additional IoT things and run more simulators to test the system with 10, 50, or 100+ devices.

2. **Customize Telemetry Schema**: Modify the simulator to include additional metrics specific to your use case (e.g., environmental sensors, energy consumption, production counts).

3. **Implement Custom Anomaly Detection**: Enhance the anomaly detection Lambda function with machine learning models using Amazon SageMaker for predictive maintenance.

4. **Add Real-time Dashboards**: Integrate Amazon QuickSight or Amazon Managed Grafana to create real-time monitoring dashboards for fleet-wide visibility.

5. **Create Custom Contact Flows**: Design specialized Amazon Connect contact flows for different support scenarios (warranty claims, technical support, parts ordering).

6. **Integrate with Ticketing Systems**: Connect the solution to external ticketing systems (ServiceNow, Jira) for automated ticket creation on critical alerts.

7. **Implement Advanced Analytics**: Use Amazon Athena to create complex queries and reports on historical data, identifying trends and optimization opportunities.

8. **Add Authentication**: Implement Amazon Cognito for user authentication and role-based access control in the frontend application.

9. **Deploy to Production**: Use AWS CDK environments to deploy separate development, staging, and production environments with appropriate security controls.

10. **Monitor Costs**: Set up AWS Cost Anomaly Detection and create detailed cost allocation tags to track expenses per device or facility.

## Cleanup

To avoid ongoing charges, delete all deployed resources:

```bash
cd deployment/infra

# Destroy CDK stack
cdk destroy
```

**Important Notes:**
- The S3 buckets may require manual deletion if they contain data. Empty the buckets first:
  ```bash
  # Get bucket name
  AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
  BUCKET="smart-products-telemetry-x-telemetry-${AWS_ACCOUNT_ID}"
  
  # Empty bucket
  aws s3 rm s3://${BUCKET}/ --recursive
  
  # Then run cdk destroy again
  cdk destroy
  ```

- If you created additional IoT things manually, delete them:
  ```bash
  aws iot delete-thing --thing-name FDM-PRNT-001 --region $AWS_REGION
  aws iot delete-thing --thing-name FDM-PRNT-002 --region $AWS_REGION
  ```

- Amazon Connect instances must be deleted separately from the AWS Console if you no longer need them.

## FAQ, known issues, additional considerations, and limitations

### Known Issues

**Issue: Diagnostics Mode Doesn't Stop After 5 Minutes**
- **Solution**: Manually toggle the diagnostics switch off in the UI. Check that the IoT command was successfully sent by verifying in the IoT Core MQTT test client.

**Issue: Deep Dive Report Generation Fails**
- **Cause**: Not enough diagnostics data collected (minimum 3 minutes required)
- **Solution**: Wait at least 3 minutes after enabling diagnostics before triggering report generation.

**Issue: Amazon Connect Chat Not Connecting**
- **Cause**: Contact flow not published or incorrect contact flow ID in frontend config
- **Solution**: Verify contact flow is published in Amazon Connect console and double-check the contact flow ID in `frontend/src/config.js`.

**Issue: Frontend Shows "No Devices Found"**
- **Cause**: Simulators not running or data not yet written to DynamoDB
- **Solution**: Verify both simulators are running and check DynamoDB table for recent entries using the validation steps.

### Additional Considerations

- **Security**: This Guidance creates IoT policies that allow device communication. In production, implement least-privilege access and use certificate rotation.

- **Data Retention**: S3 lifecycle policies are not configured by default. Consider implementing automated data archival to Amazon S3 Glacier for cost optimization.

- **Billing**: Amazon Connect charges are based on usage (per-minute for chat). Monitor usage carefully in production environments.

- **Scalability**: DynamoDB is configured with on-demand capacity. For predictable workloads with more than 100 devices, consider switching to provisioned capacity with auto-scaling.

- **Diagnostics Storage**: Diagnostics mode generates significantly more data (5-second intervals). Use sparingly and only when needed for troubleshooting.

- **Presigned URL Expiration**: Deep dive report URLs expire after 7 days. Download important reports for long-term storage.

### Feedback

For any feedback, questions, or suggestions, please use the issues tab in the GitHub repository.

## Notices

*Customers are responsible for making their own independent assessment of the information in this Guidance. This Guidance: (a) is for informational purposes only, (b) represents AWS current product offerings and practices, which are subject to change without notice, and (c) does not create any commitments or assurances from AWS and its affiliates, suppliers or licensors. AWS products or services are provided "as is" without warranties, representations, or conditions of any kind, whether express or implied. AWS responsibilities and liabilities to its customers are controlled by AWS agreements, and this Guidance is not part of, nor does it modify, any agreement between AWS and its customers.*

---

## Appendix A: Architecture Overview

### High-Level Data Flow

```
┌──────────────────────────────────────────────────────────────┐
│                    DEVICE LAYER                              │
│  Python Simulators (FDM-PRNT-001, FDM-PRNT-002)              │
└────────────────────┬─────────────────────────────────────────┘
                     │ MQTT (TLS 1.2)
                     ↓
┌──────────────────────────────────────────────────────────────┐
│                   AWS IoT CORE                               │
│  - Device Registry & Authentication                          │
│  - MQTT Broker                                               │
│  - Device Shadows                                            │
└────────────────────┬─────────────────────────────────────────┘
                     │ IoT Rules Engine (3 parallel rules)
        ┌────────────┼────────────┐
        ↓            ↓            ↓
┌──────────┐  ┌──────────┐  ┌──────────┐
│DynamoDB  │  │ Kinesis  │  │  Lambda  │
│(Current) │  │Firehose  │  │(Anomaly) │
└──────────┘  └─────┬────┘  └─────┬────┘
                    ↓             ↓
              ┌──────────┐  ┌──────────┐
              │    S3    │  │DynamoDB  │
              │(Parquet) │  │(Alerts)  │
              └─────┬────┘  └──────────┘
                    ↓
              ┌───────────┐
              │  Athena   │
              │(Analytics)│
              └───────────┘

┌──────────────────────────────────────────────────────────────┐
│                   USER INTERFACE                             │
└──────────────────────────────────────────────────────────────┘

React Frontend (localhost:5173)
        ↓ HTTP
API Gateway
        ↓
    ┌───┴───┬───────────┬──────────────┐
    ↓       ↓           ↓              ↓
DeviceAPI CommandAPI ConnectChatAPI ContextAPI
Lambda   Lambda      Lambda         Lambda
    ↓       ↓           ↓              ↓
DynamoDB IoT Core   Amazon         DynamoDB
                    Connect        + S3
```

## Appendix B: Data Schemas

### Telemetry Data Schema

__Purpose__: Operational metrics published every 30 seconds during normal operation

The telemetry data follows an __MTConnect-inspired structure__—the manufacturing industry standard for machine tool data—organized hierarchically for easy analysis and alerting.

__Complete Telemetry Schema:__

```json
{
  "printer_id": "FDM-PRNT-042",
  "timestamp": "2026-01-21T09:07:45Z",
  "thermal_and_environmental": {
    "nozzle_temperature": {
      "value": 245.2,
      "unit": "CELSIUS",
      "status": "NORMAL"
    },
    "bed_temperature": {
      "value": 110.5,
      "unit": "CELSIUS",
      "status": "NORMAL"
    },
    "chamber_temperature": {
      "value": 65.0,
      "unit": "CELSIUS",
      "status": "WARNING",
      "message": "High ambient temp"
    }
  },
  "mechanical_and_motion_health": {
    "axis_load": {
      "x_axis": 15.4,
      "y_axis": 18.2,
      "z_axis": 5.1,
      "unit": "PERCENT"
    },
    "vibration_rms": {
      "value": 0.042,
      "unit": "G",
      "threshold_exceeded": false
    },
    "position_actual": {
      "x": 120.004,
      "y": 85.502,
      "z": 12.000,
      "unit": "MILLIMETER"
    }
  },
  "extrusion_and_material_feed": {
    "extruder_rotary_velocity": {
      "value": 45.0,
      "unit": "REVOLUTION/MINUTE"
    },
    "extruder_torque": {
      "value": 0.85,
      "unit": "NEWTON_METER",
      "load_pct": 65
    },
    "maintenance_metrics": {
      "nozzle_accumulated_time": 420.5,
      "filament_remaining_meters": 154.2,
      "service_interval_hours": 1000
    }
  },
  "status_and_operational_metrics": {
    "execution_state": "ACTIVE",
    "controller_mode": "AUTOMATIC",
    "system_condition": {
      "level": "NORMAL",
      "native_code": "0",
      "description": "System performing within nominal parameters"
    },
    "overall_equipment_effectiveness": {
      "availability": 0.98,
      "performance": 0.94,
      "quality": 0.99
    }
  }
}
```

### Diagnostics Data Schema

__Purpose__: Deep hardware and firmware diagnostics published every 5 seconds when diagnostics mode is active

The diagnostics payload provides comprehensive low-level insights into device health, including MCU performance, stepper motor diagnostics, power systems, thermal control, and error logs. This data is essential for troubleshooting, predictive maintenance, and generating detailed deep-dive reports.

__Key Diagnostic Categories:__

- __MCU Core Metrics__: Temperature, CPU usage, RAM/Flash utilization, uptime, watchdog triggers
- __Stepper Motor Drivers__ (X, Y, Z, Extruder): Temperature, current draw, step counts, missed steps, stall detection
- __Heater Control Systems__: PWM duty cycles, power consumption, PID tuning parameters, thermistor readings
- __Power Supply__: Multi-rail voltage monitoring, current consumption, PSU temperature
- __Cooling Systems__: Fan speeds (RPM), PWM duty cycles for hotend, part cooling, and board fans
- __Sensors__: Endstop states, accelerometer readings, filament sensor, Z-probe
- __Communication Buses__: UART, I2C, SPI statistics and error counts
- __Storage__: SD card operations, read/write errors
- __Motion Control__: Motion planner queue usage, G-code command queue, buffer underruns
- __Logs__: Error and warning counts with timestamps

__Sample Diagnostics Payload:__

```json
{
  "printer_id": "FDM-PRNT-001",
  "timestamp": "2026-01-30T08:15:42Z",
  "diagnosis_type": "DEEP_MCU_DIAGNOSTICS",
  "diagnosis_interval_seconds": 5,
  
  "mcu_core_temp_celsius": 48.3,
  "mcu_cpu_usage_percent": 34.2,
  "mcu_cpu_clock_mhz": 168.0,
  "mcu_ram_used_kb": 42.8,
  "mcu_ram_total_kb": 128.0,
  "mcu_flash_used_kb": 234.5,
  "mcu_flash_total_kb": 512.0,
  "mcu_uptime_hours": 847.3,
  "mcu_watchdog_triggers_count": 0,
  "mcu_loop_time_avg_microseconds": 125,
  "mcu_loop_time_max_microseconds": 483,
  
  "x_stepper_driver_temp_celsius": 52.1,
  "x_stepper_current_ma": 1200,
  "x_stepper_step_count_total": 45829341,
  "x_stepper_missed_steps_count": 3,
  "x_stepper_stall_guard_value": 42,
  "x_stepper_pwm_duty_percent": 67.3,
  
  "y_stepper_driver_temp_celsius": 54.7,
  "y_stepper_current_ma": 1200,
  "y_stepper_step_count_total": 38291047,
  "y_stepper_missed_steps_count": 1,
  
  "z_stepper_driver_temp_celsius": 45.2,
  "z_stepper_current_ma": 800,
  "z_stepper_step_count_total": 12847392,
  "z_stepper_missed_steps_count": 0,
  
  "extruder_stepper_driver_temp_celsius": 58.9,
  "extruder_stepper_current_ma": 1000,
  "extruder_stepper_step_count_total": 89473621,
  "extruder_stepper_missed_steps_count": 12,
  
  "nozzle_heater_pwm_percent": 48.3,
  "nozzle_heater_power_watts": 28.7,
  "nozzle_thermistor_adc_raw": 2847,
  "nozzle_pid_p_term": 12.4,
  "nozzle_pid_i_term": 8.2,
  "nozzle_pid_d_term": -1.3,
  
  "bed_heater_pwm_percent": 35.2,
  "bed_heater_power_watts": 84.5,
  "bed_thermistor_adc_raw": 3124,
  "bed_pid_p_term": 8.9,
  "bed_pid_i_term": 5.3,
  "bed_pid_d_term": -0.8,
  
  "psu_voltage_24v_rail": 24.12,
  "psu_voltage_12v_rail": 12.04,
  "psu_voltage_5v_rail": 5.02,
  "psu_voltage_3v3_rail": 3.31,
  "psu_current_total_amps": 8.45,
  "psu_temp_celsius": 42.8,
  "psu_fan_rpm": 2340,
  
  "cooling_fan_hotend_rpm": 4850,
  "cooling_fan_part_rpm": 3420,
  "cooling_fan_board_rpm": 2150,
  
  "accelerometer_x_raw": 124,
  "accelerometer_y_raw": -87,
  "accelerometer_z_raw": 1048,
  
  "motion_planner_queue_size": 32,
  "motion_planner_queue_usage": 18,
  "gcode_command_queue_usage": 4,
  "gcode_commands_processed_total": 1847392,
  
  "error_log_entries_count": 0,
  "warning_log_entries_count": 23,
  "last_error_code": "E000",
  
  "firmware_version": "v2.1.0",
  "firmware_build_date": "2025-12-15"
}
```

__Usage__: Diagnostics mode can be activated via IoT Core commands sent to the device. The diagnostics data is stored in DynamoDB and used to generate comprehensive deep-dive reports with statistical analysis and visualizations (Plotly charts showing correlations, distributions, time series, etc.).

---

## Appendix C: Project Structure

```sh
guidance-for-smart-products-and-telemetry-driven-x-on-aws/
├── .gitignore                         # Git ignore rules
├── CODE_OF_CONDUCT.md                 # Community code of conduct
├── CONTRIBUTING.md                    # Contribution guidelines
├── LICENSE                            # License information
├── README.md                          # This file - complete documentation
│
├── assets/                            # Documentation assets
│   ├── .gitkeep                      # Git directory placeholder
│   └── flow.gif                      # Demo flow animation
│
├── deployment/                        # Deployment-related files
│   ├── .gitkeep                      # Git directory placeholder
│   │
│   ├── bootstrap/                    # Device provisioning scripts
│   │   └── bootstrap-iot-thing.sh   # Creates IoT Things & certificates
│   │
│   └── infra/                        # AWS CDK infrastructure (TypeScript)
│       ├── .gitignore               # Infrastructure-specific gitignore
│       ├── cdk.json                 # CDK configuration
│       ├── package.json             # Node.js dependencies
│       ├── tsconfig.json            # TypeScript configuration
│       ├── template.yaml            # CloudFormation template
│       │
│       ├── bin/
│       │   └── smart-products-app.ts # CDK app entry point
│       │
│       ├── lib/
│       │   └── smart-products-stack.ts # Main CDK stack definition
│       │
│       └── lambda/                   # Lambda function code
│           ├── anomaly-detector/
│           │   └── index.py         # Anomaly detection logic
│           ├── command-publisher/
│           │   └── index.py         # IoT command publishing
│           ├── connect-chat/
│           │   └── index.py         # Amazon Connect chat integration
│           ├── connect-context/
│           │   └── index.py         # Device context retrieval
│           ├── data-transform/
│           │   └── index.py         # Kinesis data transformation
│           ├── device-api/
│           │   └── index.py         # REST API for device operations
│           └── diagnostics-retrieval/
│               └── index.py         # Deep-dive report generation
│
└── source/                            # Application source code
    ├── .gitkeep                      # Git directory placeholder
    │
    ├── device-simulator/             # Python telemetry simulator
    │   ├── pyproject.toml           # Python project configuration (uv)
    │   ├── simulator.py             # Main simulator script
    │   └── uv.lock                  # Dependency lock file (uv)
    │
    └── frontend/                     # React + Vite web application
        ├── index.html               # HTML entry point
        ├── favicon.svg              # App icon
        ├── package.json             # Node dependencies
        ├── package-lock.json        # Dependency lock file
        ├── vite.config.js           # Vite bundler config
        ├── tailwind.config.js       # Tailwind CSS config
        ├── postcss.config.js        # PostCSS config
        │
        └── src/
            ├── main.jsx             # React entry point
            ├── App.jsx              # Main app component with routing
            ├── index.css            # Global styles (Tailwind)
            ├── config.js.template   # API & AWS configuration template
            │
            ├── components/          # React UI components
            │   ├── ChatWidget.jsx   # Amazon Connect chat widget
            │   ├── Dashboard.jsx    # Device overview dashboard
            │   ├── DeviceCard.jsx   # Device status card
            │   ├── DeviceDetail.jsx # Detailed device view
            │   └── PrinterIcon.jsx  # Printer icon component
            │
            ├── services/
            │   └── api.js           # API Gateway client
            │
            └── img/                 # Static images
                ├── prnt-img1.png
                ├── prnt-img2.png
                └── prnt-img3.jpeg
```
