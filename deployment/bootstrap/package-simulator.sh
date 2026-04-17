#!/bin/bash

###############################################################################
# Simulator Packaging Script
#
# Packages the device-simulator folder (including IoT certs for the given
# device) into a self-contained zip that can be shipped to any Windows machine.
# On the target machine the recipient only needs to unzip and run:
#   Windows: run.bat
#
# The run script will:
#   1. Install uv (Python toolchain) if missing
#   2. Exchange the device's IoT certificate for temporary AWS credentials
#      via the IoT Credential Provider endpoint — no long-term creds needed
#   3. Launch simulator.py with the baked-in endpoint and device ID
#
# Usage:
#   ./package-simulator.sh <DEVICE_ID>
#   ./package-simulator.sh FDM-PRNT-001
#   ./package-simulator.sh FDM-PRNT-001 us-east-1   # optional region override
#
# Prerequisites:
#   - bootstrap-iot-thing.sh must have been run first for the given DEVICE_ID
#   - AWS CLI configured with sufficient permissions (iot:DescribeEndpoint,
#     cloudformation:DescribeStacks)
###############################################################################

set -e

# Colors
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
print_info()    { echo -e "${BLUE}[INFO]${NC} $1"; }
print_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
print_warning() { echo -e "${YELLOW}[WARNING]${NC} $1"; }
print_error()   { echo -e "${RED}[ERROR]${NC} $1"; }
print_header()  { echo ""; echo "======================================================================"; echo "$1"; echo "======================================================================"; echo ""; }

# ── argument parsing ──────────────────────────────────────────────────────────
if [ $# -eq 0 ]; then
    print_error "Usage: $0 <DEVICE_ID> [AWS_REGION]"
    print_info  "Example: $0 FDM-PRNT-001"
    print_info  "         $0 FDM-PRNT-001 us-east-1"
    exit 1
fi

DEVICE_ID="$1"
REGION="${2:-${AWS_REGION:-us-west-2}}"
STACK_NAME="${STACK_NAME:-SmartProductsTelemetryXStack}"

# ── paths ─────────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SIMULATOR_SRC="$SCRIPT_DIR/../../source/device-simulator"
CERT_DIR="$SIMULATOR_SRC/certs/$DEVICE_ID"
ZIP_NAME="simulator-${DEVICE_ID}.zip"
ZIP_PATH="$SIMULATOR_SRC/$ZIP_NAME"

print_header "Simulator Packager"
print_info "Device ID  : $DEVICE_ID"
print_info "Region     : $REGION"
print_info "Stack      : $STACK_NAME"
print_info "Source     : $SIMULATOR_SRC"
print_info "Output     : $ZIP_PATH"

# ── pre-flight checks ─────────────────────────────────────────────────────────
print_header "Pre-flight Checks"

if [ ! -d "$SIMULATOR_SRC" ]; then
    print_error "Simulator source directory not found: $SIMULATOR_SRC"; exit 1
fi
print_success "Simulator source directory found"

if [ ! -d "$CERT_DIR" ]; then
    print_error "Certificate directory not found: $CERT_DIR"
    print_info  "Run bootstrap-iot-thing.sh first:"
    print_info  "  ./bootstrap-iot-thing.sh $DEVICE_ID $REGION"
    exit 1
fi
print_success "Certificate directory found"

for f in "${DEVICE_ID}-certificate.pem.crt" "${DEVICE_ID}-private.pem.key" "AmazonRootCA1.pem"; do
    if [ ! -f "$CERT_DIR/$f" ]; then
        print_error "Missing certificate file: $CERT_DIR/$f"
        print_info  "Re-run bootstrap-iot-thing.sh to regenerate certificates."
        exit 1
    fi
done
print_success "All required certificate files present"

# ── query config from AWS ─────────────────────────────────────────────────────
print_header "Querying AWS Configuration"

# IoT data endpoint (for MQTT)
print_info "Querying IoT data endpoint..."
IOT_ENDPOINT=$(aws iot describe-endpoint \
    --endpoint-type iot:Data-ATS \
    --region "$REGION" \
    --query endpointAddress \
    --output text)
print_success "IoT data endpoint     : $IOT_ENDPOINT"

# IoT credential provider endpoint (for cert→STS exchange)
print_info "Querying IoT credential provider endpoint..."
CRED_PROVIDER_ENDPOINT=$(aws iot describe-endpoint \
    --endpoint-type iot:CredentialProvider \
    --region "$REGION" \
    --query endpointAddress \
    --output text)
print_success "Cred provider endpoint: $CRED_PROVIDER_ENDPOINT"

# Role alias from CloudFormation stack output
print_info "Querying IoT Role Alias from CloudFormation stack '$STACK_NAME'..."
ROLE_ALIAS=$(aws cloudformation describe-stacks \
    --stack-name "$STACK_NAME" \
    --region "$REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='IoTRoleAlias'].OutputValue" \
    --output text 2>/dev/null || true)

if [ -z "$ROLE_ALIAS" ] || [ "$ROLE_ALIAS" = "None" ]; then
    print_warning "Could not read IoTRoleAlias from stack outputs."
    print_info    "Falling back to default role alias name pattern."
    PROJECT_PREFIX="${STACK_NAME%Stack}"
    ROLE_ALIAS=$(echo "$PROJECT_PREFIX" | sed 's/\([A-Z]\)/-\1/g' | sed 's/^-//' | tr '[:upper:]' '[:lower:]')-device-role-alias
    print_info "Derived role alias: $ROLE_ALIAS"
fi
print_success "Role alias: $ROLE_ALIAS"

# ── build zip ─────────────────────────────────────────────────────────────────
print_header "Building Package"

if [ -f "$ZIP_PATH" ]; then
    print_warning "Removing existing package: $ZIP_NAME"
    rm "$ZIP_PATH"
fi

STAGING_DIR=$(mktemp -d)
STAGE="$STAGING_DIR/device-simulator"
mkdir -p "$STAGE"

print_info "Copying simulator files..."
cp "$SIMULATOR_SRC/simulator.py"   "$STAGE/"
cp "$SIMULATOR_SRC/pyproject.toml" "$STAGE/"

# Patch run.bat — substitute all placeholders
print_info "Patching run.bat with baked-in config..."
sed \
    -e "s|__AWS_REGION__|${REGION}|g" \
    -e "s|__IOT_ENDPOINT__|${IOT_ENDPOINT}|g" \
    -e "s|__CRED_PROVIDER_HOST__|${CRED_PROVIDER_ENDPOINT}|g" \
    -e "s|__ROLE_ALIAS__|${ROLE_ALIAS}|g" \
    -e "s|__DEVICE_ID__|${DEVICE_ID}|g" \
    "$SIMULATOR_SRC/run.bat" > "$STAGE/run.bat"

# IoT certificates for this device only
print_info "Copying certificates for $DEVICE_ID..."
mkdir -p "$STAGE/certs/$DEVICE_ID"
cp "$CERT_DIR/${DEVICE_ID}-certificate.pem.crt" "$STAGE/certs/$DEVICE_ID/"
cp "$CERT_DIR/${DEVICE_ID}-private.pem.key"     "$STAGE/certs/$DEVICE_ID/"
cp "$CERT_DIR/AmazonRootCA1.pem"                "$STAGE/certs/$DEVICE_ID/"

# Embed a README
cat > "$STAGE/README.txt" << EOF
FDM Printer Simulator – ${DEVICE_ID}
======================================

This package is pre-configured for device: ${DEVICE_ID}
Region   : ${REGION}
Endpoint : ${IOT_ENDPOINT}

The device certificate inside certs/${DEVICE_ID}/ is used to obtain temporary
AWS credentials from the IoT Credential Provider. No long-term AWS credentials
or AWS CLI configuration is required on the target machine.

Quick Start (Windows)
---------------------
  Unzip and double-click run.bat  (or open a Command Prompt and run: run.bat)

Requirements: Windows 10/11 with PowerShell 7 (pwsh) installed.
  Install pwsh: https://aka.ms/powershell

The run.bat script will:
  1. Install uv (https://docs.astral.sh/uv/) if not already present
  2. Exchange the device certificate for temporary STS credentials (~12 h)
     via the IoT Credential Provider (no long-term AWS creds needed)
  3. Launch simulator.py using uv (Python + deps auto-managed)

Scenarios (pass as extra args)
--------------------------------
  --scenario normal       Baseline operation        (default)
  --scenario degradation  Thermal drift / vibration
  --scenario critical     Extruder jam / fault
  --scenario recovery     Returning to normal

  --interval <seconds>    Telemetry publish interval (default: 1)

Examples
--------
  run.bat --scenario degradation --interval 5
  run.bat --scenario critical
EOF

# Zip
print_info "Creating zip archive..."
(cd "$STAGING_DIR" && zip -r "$ZIP_PATH" "device-simulator" \
    -x "*.DS_Store" -x "__pycache__/*" -x "*.pyc")

rm -rf "$STAGING_DIR"

# ── summary ───────────────────────────────────────────────────────────────────
ZIP_SIZE=$(du -sh "$ZIP_PATH" | cut -f1)
print_header "Package Ready"
print_success "Created : $ZIP_PATH  ($ZIP_SIZE)"
echo ""
echo "  Ship this zip to any Windows machine that should run the ${DEVICE_ID} simulator."
echo "  No AWS credentials are required on the target — the IoT certificate"
echo "  handles authentication via the credential provider."
echo ""
echo "  Target machine quick start:"
echo "    Windows: unzip → run.bat  (requires pwsh / PowerShell 7)"
echo ""
