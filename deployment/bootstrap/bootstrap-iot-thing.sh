#!/bin/bash

###############################################################################
# AWS IoT Thing Bootstrap Script
# Creates IoT Thing, generates certificates, and configures device simulator
###############################################################################

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Configuration
STACK_NAME="${STACK_NAME:-SmartProductsTelemetryXStack}"
REGION="${AWS_REGION:-us-west-2}"

# Function to print colored messages
print_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

print_header() {
    echo ""
    echo "======================================================================"
    echo "$1"
    echo "======================================================================"
    echo ""
}

# Check prerequisites
check_prerequisites() {
    print_header "Checking Prerequisites"
    
    # Check AWS CLI
    if ! command -v aws &> /dev/null; then
        print_error "AWS CLI not found. Please install it first."
        exit 1
    fi
    print_success "AWS CLI found"
    
    # Check jq
    if ! command -v jq &> /dev/null; then
        print_error "jq not found. Please install it first (brew install jq)"
        exit 1
    fi
    print_success "jq found"
    
    # Check AWS credentials
    if ! aws sts get-caller-identity &> /dev/null; then
        print_error "AWS credentials not configured. Run 'aws configure'"
        exit 1
    fi
    print_success "AWS credentials configured"
    
    # Get account ID
    ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
    print_info "AWS Account ID: $ACCOUNT_ID"
    print_info "AWS Region: $REGION"
}

# Get stack outputs
get_stack_outputs() {
    print_header "Retrieving Stack Outputs"
    
    # Check if stack exists
    if ! aws cloudformation describe-stacks \
        --stack-name "$STACK_NAME" \
        --region "$REGION" &> /dev/null; then
        print_error "CloudFormation stack '$STACK_NAME' not found in region $REGION"
        print_info "Please deploy the infrastructure first:"
        print_info "  cd infrastructure"
        print_info "  ./deploy.sh"
        exit 1
    fi
    
    # Get IoT endpoint
    IOT_ENDPOINT=$(aws iot describe-endpoint \
        --endpoint-type iot:Data-ATS \
        --region "$REGION" \
        --query endpointAddress \
        --output text)
    print_info "IoT Endpoint: $IOT_ENDPOINT"
    
    # Get IoT policy name
    IOT_POLICY=$(aws cloudformation describe-stacks \
        --stack-name "$STACK_NAME" \
        --region "$REGION" \
        --query "Stacks[0].Outputs[?OutputKey=='IoTPolicyName'].OutputValue" \
        --output text)
    print_info "IoT Policy: $IOT_POLICY"

}

# Create IoT Thing
create_iot_thing() {
    local DEVICE_ID=$1
    
    print_header "Creating IoT Thing: $DEVICE_ID"
    
    # Check if thing already exists
    if aws iot describe-thing \
        --thing-name "$DEVICE_ID" \
        --region "$REGION" &> /dev/null; then
        print_warning "IoT Thing '$DEVICE_ID' already exists"
        read -p "Do you want to recreate it? (y/N): " -n 1 -r
        echo
        if [[ ! $REPLY =~ ^[Yy]$ ]]; then
            print_info "Skipping thing creation"
            return 0
        fi
        
        # Delete existing thing
        print_info "Deleting existing thing..."
        delete_iot_thing "$DEVICE_ID"
    fi
    
    # Create the thing
    print_info "Creating IoT Thing..."
    aws iot create-thing \
        --thing-name "$DEVICE_ID" \
        --region "$REGION"
        > /dev/null
    print_success "IoT Thing created: $DEVICE_ID"
}

# Create and attach certificates
create_certificates() {
    local DEVICE_ID=$1
    local CERT_DIR="../../source/device-simulator/certs/$DEVICE_ID"
    
    print_header "Creating Certificates for $DEVICE_ID"
    
    # Create certificate directory
    mkdir -p "$CERT_DIR"
    print_info "Certificate directory: $CERT_DIR"
    
    # Create keys and certificate
    print_info "Generating certificate and keys..."
    CERT_OUTPUT=$(aws iot create-keys-and-certificate \
        --set-as-active \
        --region "$REGION" \
        --output json)
    
    # Extract certificate details
    CERT_ARN=$(echo "$CERT_OUTPUT" | jq -r '.certificateArn')
    CERT_ID=$(echo "$CERT_OUTPUT" | jq -r '.certificateId')
    CERTIFICATE_PEM=$(echo "$CERT_OUTPUT" | jq -r '.certificatePem')
    PRIVATE_KEY=$(echo "$CERT_OUTPUT" | jq -r '.keyPair.PrivateKey')
    PUBLIC_KEY=$(echo "$CERT_OUTPUT" | jq -r '.keyPair.PublicKey')
    
    print_info "Certificate ID: $CERT_ID"
    
    # Save certificate and keys
    echo "$CERTIFICATE_PEM" > "$CERT_DIR/${DEVICE_ID}-certificate.pem.crt"
    echo "$PRIVATE_KEY" > "$CERT_DIR/${DEVICE_ID}-private.pem.key"
    echo "$PUBLIC_KEY" > "$CERT_DIR/${DEVICE_ID}-public.pem.key"
    
    # Download Amazon Root CA
    print_info "Downloading Amazon Root CA..."
    curl -s https://www.amazontrust.com/repository/AmazonRootCA1.pem \
        > "$CERT_DIR/AmazonRootCA1.pem"
    
    # Set file permissions
    chmod 644 "$CERT_DIR/${DEVICE_ID}-certificate.pem.crt"
    chmod 644 "$CERT_DIR/${DEVICE_ID}-public.pem.key"
    chmod 600 "$CERT_DIR/${DEVICE_ID}-private.pem.key"
    
    print_success "Certificates saved to $CERT_DIR"
    
    # Attach policy to certificate
    print_info "Attaching IoT policy to certificate..."
    aws iot attach-policy \
        --policy-name "$IOT_POLICY" \
        --target "$CERT_ARN" \
        --region "$REGION"
    print_success "Policy attached"
    
    # Attach certificate to thing
    print_info "Attaching certificate to thing..."
    aws iot attach-thing-principal \
        --thing-name "$DEVICE_ID" \
        --principal "$CERT_ARN" \
        --region "$REGION"
    print_success "Certificate attached to thing"
    
    # Store certificate ARN for cleanup
    echo "$CERT_ARN" > "$CERT_DIR/.cert_arn"
}

# Print summary
print_summary() {
    local DEVICE_ID=$1
    
    print_header "Bootstrap Complete!"
    
    echo "Device ID: $DEVICE_ID"
    echo "IoT Endpoint: $IOT_ENDPOINT"
    echo "Region: $REGION"
    echo ""
    echo "Next steps:"
    echo "  1. Install Python dependencies:"
    echo "     cd ../device-simulator"
    echo "     pip install -r requirements.txt"
    echo ""
    echo "  2. Start the simulator:"
    echo "     python simulator.py --device-id $DEVICE_ID"
    echo ""
    echo "  3. Try different scenarios:"
    echo "     python simulator.py --device-id $DEVICE_ID --scenario degradation"
    echo ""
    echo "  4. View telemetry in AWS IoT Core console:"
    echo "     https://console.aws.amazon.com/iot/home?region=$REGION#/test"
    echo ""
}

# Main execution
main() {
    # Check arguments
    if [ $# -eq 0 ]; then
        print_error "Usage: $0 <DEVICE_ID> [AWS_REGION]"
        print_info "Example: $0 FDM-PRNT-001"
        print_info "         $0 FDM-PRNT-002 us-east-1"
        exit 1
    fi
    
    local DEVICE_ID=$1
    
    # Override region if provided
    if [ $# -eq 2 ]; then
        REGION=$2
    fi
    
    print_header "AWS IoT Thing Bootstrap"
    print_info "Device ID: $DEVICE_ID"
    print_info "Stack Name: $STACK_NAME"
    print_info "Region: $REGION"
    
    # Run bootstrap steps
    check_prerequisites
    get_stack_outputs
    create_iot_thing "$DEVICE_ID"
    create_certificates "$DEVICE_ID"
    print_summary "$DEVICE_ID"
}

# Run main function
main "$@"
