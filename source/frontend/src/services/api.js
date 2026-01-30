import { AWS_CONFIG } from '../config';

class ApiService {
  constructor() {
    this.baseUrl = AWS_CONFIG.apiGatewayUrl;
  }

  async fetchDevices() {
    try {
      const response = await fetch(`${this.baseUrl}/devices`);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      return JSON.parse(data.body || '[]');
    } catch (error) {
      console.error('Error fetching devices:', error);
      return [];
    }
  }

  async fetchDeviceStatus(deviceId) {
    try {
      const response = await fetch(`${this.baseUrl}/device/${deviceId}/status`);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      return data;
    } catch (error) {
      console.error(`Error fetching status for ${deviceId}:`, error);
      return null;
    }
  }

  async fetchDeviceAlerts(deviceId) {
    try {
      const response = await fetch(`${this.baseUrl}/device/${deviceId}/alerts`);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      return data;
    } catch (error) {
      console.error(`Error fetching alerts for ${deviceId}:`, error);
      return [];
    }
  }

  async sendCommand(deviceId, scenario, additionalOptions = {}) {
    try {
      // This will call a Lambda function that publishes to IoT topic
      const response = await fetch(`${this.baseUrl}/device/${deviceId}/command`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          command: 'set_scenario', 
          scenario,
          ...additionalOptions
        }),
      });
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      return await response.json();
    } catch (error) {
      console.error(`Error sending command to ${deviceId}:`, error);
      throw error;
    }
  }

  async startConnectChat(deviceId, deviceContext = {}) {
    try {
      // Calculate OEE
      const availability = parseFloat(deviceContext.availability) || 0;
      const performance = parseFloat(deviceContext.performance) || 0;
      const quality = parseFloat(deviceContext.quality) || 0;
      const oee = availability * performance * quality;
      
      const response = await fetch(`${this.baseUrl}/connect/start-chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ 
          deviceId,
          deviceContext,
          contactFlowId: AWS_CONFIG.connectContactFlowId,
          attributes: {
            DeviceId: String(deviceContext.device_id || deviceId),
            DeviceType: 'FDM 3D Printer',
            ExecutionState: String(deviceContext.execution_state || 'UNKNOWN'),
            ConditionLevel: String(deviceContext.condition_level || 'NORMAL'),
            Location: `${deviceContext.building_id || 'Unknown'}, Floor ${deviceContext.floor || 'N/A'}`,
            
            // Thermal
            NozzleTemp: deviceContext.nozzle_temp ? String(parseFloat(deviceContext.nozzle_temp).toFixed(1)) : 'N/A',
            NozzleTempStatus: String(deviceContext.nozzle_temp_status || ''),
            BedTemp: deviceContext.bed_temp ? String(parseFloat(deviceContext.bed_temp).toFixed(1)) : 'N/A',
            BedTempStatus: String(deviceContext.bed_temp_status || ''),
            ChamberTemp: deviceContext.chamber_temp ? String(parseFloat(deviceContext.chamber_temp).toFixed(1)) : 'N/A',
            
            // Mechanical
            XAxisLoad: String(deviceContext.x_axis_load || 'N/A'),
            YAxisLoad: String(deviceContext.y_axis_load || 'N/A'),
            ZAxisLoad: String(deviceContext.z_axis_load || 'N/A'),
            Vibration: deviceContext.vibration ? String(parseFloat(deviceContext.vibration).toFixed(3)) : 'N/A',
            VibrationThreshold: String(deviceContext.vibration_threshold_exceeded || false),
            PositionX: deviceContext.position_x ? String(parseFloat(deviceContext.position_x).toFixed(2)) : 'N/A',
            PositionY: deviceContext.position_y ? String(parseFloat(deviceContext.position_y).toFixed(2)) : 'N/A',
            PositionZ: deviceContext.position_z ? String(parseFloat(deviceContext.position_z).toFixed(2)) : 'N/A',
            
            // Extrusion
            ExtruderLoad: String(deviceContext.extruder_load_pct || 'N/A'),
            ExtruderTorque: deviceContext.extruder_torque ? String(parseFloat(deviceContext.extruder_torque).toFixed(2)) : 'N/A',
            
            // Maintenance
            FilamentRemaining: deviceContext.filament_remaining ? String(parseFloat(deviceContext.filament_remaining).toFixed(1)) : 'N/A',
            NozzleTime: deviceContext.nozzle_accumulated_time ? String(parseFloat(deviceContext.nozzle_accumulated_time).toFixed(1)) : 'N/A',
            
            // OEE (calculated)
            OEE: oee > 0 ? String((oee * 100).toFixed(0)) : 'N/A',
            
            // Meta
            ActiveAlerts: String(deviceContext.active_alerts_count || 0),
            FirmwareVersion: String(deviceContext.firmware_version || 'Unknown')
          }
        }),
      });
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      return await response.json();
    } catch (error) {
      console.error('Error starting Connect chat:', error);
      throw error;
    }
  }
}

export const apiService = new ApiService();
