import { Logger } from 'homebridge';
import { Client } from 'tplink-smarthome-api';

export class TPLinkController {
  private client: Client;
  private device: any;
  private initPromise: Promise<boolean> | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private readonly retryMs = 10000;

  constructor(
    private log: Logger,
    private config: any,
  ) {
    this.client = new Client();
    void this.initializeDevice();
  }

  private scheduleRetry() {
    if (this.retryTimer || this.device) {
      return;
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.initializeDevice();
    }, this.retryMs);
  }

  private markDisconnected(error: unknown) {
    this.device = undefined;
    this.log.error('TP-Link device unreachable, retrying connection:', error);
    this.scheduleRetry();
  }

  private async ensureDevice(): Promise<boolean> {
    if (this.device) {
      return true;
    }
    return this.initializeDevice();
  }

  private async initializeDevice(): Promise<boolean> {
    if (this.device) {
      return true;
    }
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = this.connectDevice().finally(() => {
      this.initPromise = null;
    });
    return this.initPromise;
  }

  private async connectDevice(): Promise<boolean> {
    try {
      this.log.info('=== TP-LINK DEVICE INITIALIZATION ===');
      this.log.info('Connecting to TP-Link device at:', this.config.tplink.host);

      this.device = await this.client.getDevice({ host: this.config.tplink.host });
      if (!this.device) {
        this.log.error('TP-Link device not found at IP:', this.config.tplink.host);
        this.scheduleRetry();
        return false;
      }

      this.log.info('TP-Link device found successfully!');
      this.log.info('Device alias:', this.device.alias);
      this.log.info('Device model:', this.device.model);
      this.log.info('Device MAC:', this.device.mac);
      this.log.info('Device IP:', this.device.host);

      this.log.info('Device capabilities:', {
        supportsEmeter: this.device.supportsEmeter,
        model: this.device.model,
        deviceType: this.device.deviceType
      });

      if (this.device.supportsEmeter) {
        this.log.info('Device supports power monitoring (HS110, etc.)');
      } else {
        this.log.info('Device does not support power monitoring - will use relay state');
      }

      try {
        const powerState = await this.device.getPowerState();
        this.log.info('Initial power state test:', powerState);
      } catch (testError) {
        this.log.error('Failed to test initial power state:', testError);
      }
      return true;
    } catch (error) {
      this.device = undefined;
      this.log.error('Failed to initialize TP-Link device:', error);
      // Au démarrage le Wi-Fi peut ne pas être encore là (ENETUNREACH).
      // Sans nouvel essai, l'allumage de la TV reste bloqué jusqu'à un redémarrage de Homebridge.
      this.scheduleRetry();
      return false;
    }
  }

  async getPowerState(): Promise<boolean> {
    try {
      if (!(await this.ensureDevice())) {
        this.log.error('TP-Link device not initialized');
        return false;
      }

      const powerState = await this.device.getPowerState();
      this.log.debug('TP-Link power state:', powerState);
      return powerState;
    } catch (error) {
      this.markDisconnected(error);
      return false;
    }
  }

  async getInUseState(): Promise<boolean> {
    this.log.debug('=== getInUseState() CALLED ===');
    try {
      if (!(await this.ensureDevice())) {
        this.log.error('TP-Link device not initialized');
        return false;
      }

      // Skip direct getInUse method - it's not working correctly
      // Force use of power consumption method for HS110
      this.log.debug('Using power consumption method for HS110');

      // Fallback: Use power consumption method
      const powerState = await this.device.getPowerState();
      this.log.debug('TP-Link power state:', powerState);
      
      if (!powerState) {
        this.log.info('TP-Link device is OFF, inUse = false');
        return false;
      }

      // For devices that support energy monitoring (HS110, etc), use power consumption
      if (this.device.supportsEmeter) {
        this.log.debug('Device supports emeter, getting emeter data...');
        try {
          // Try different ways to get emeter data
          let emeter;
          if (typeof this.device.getEmeterRealtime === 'function') {
            this.log.info('Using getEmeterRealtime method');
            emeter = await this.device.getEmeterRealtime();
          } else if (typeof this.device.getEmeter === 'function') {
            this.log.info('Using getEmeter method');
            emeter = await this.device.getEmeter();
          } else if (typeof this.device.getRealtime === 'function') {
            this.log.info('Using getRealtime method');
            emeter = await this.device.getRealtime();
          } else if (this.device.emeter && typeof this.device.emeter.getRealtime === 'function') {
            this.log.debug('Using device.emeter.getRealtime method');
            emeter = await this.device.emeter.getRealtime();
          } else {
            this.log.error('No emeter method found on device');
            this.log.info('Available methods:', Object.getOwnPropertyNames(this.device));
            this.log.info('Emeter object:', this.device.emeter);
            if (this.device.emeter) {
              this.log.info('Emeter methods:', Object.getOwnPropertyNames(this.device.emeter));
            }
            throw new Error('No emeter method available');
          }
          const powerConsumption = emeter.power;
          this.log.debug('TP-Link power consumption:', powerConsumption, 'W');
          
          // Use the same logic as homebridge-tplink-smarthome plugin
          // Check if device is powered on first
          if (!powerState) {
            this.log.info('TP-Link device is OFF, inUse = false');
            return false;
          }
          
          // Use 3W threshold (same as your homebridge-tplink-smarthome config)
          const threshold = 3; // This should match your inUseThreshold config
          const inUse = powerConsumption > threshold;
          this.log.debug('TP-Link inUse state (emeter method):', inUse, '(power:', powerConsumption, 'W, threshold:', threshold, 'W)');
          
          // Log detailed emeter data for debugging
          this.log.debug('Full emeter data:', {
            power: emeter.power,
            voltage: emeter.voltage,
            current: emeter.current,
            total: emeter.total
          });
          
          return inUse;
        } catch (emeterError) {
          this.log.error('Failed to get power consumption:', emeterError);
          this.log.warn('Falling back to power state');
          return powerState;
        }
      } else {
        this.log.info('Device does not support emeter, using power state');
        return powerState;
      }
    } catch (error) {
      this.markDisconnected(error);
      return false;
    }
  }

  async getPowerConsumption(): Promise<number> {
    try {
      if (!(await this.ensureDevice())) {
        this.log.error('TP-Link device not initialized');
        return 0;
      }

      // Check if device supports emeter (energy monitoring)
      if (this.device.supportsEmeter && typeof this.device.getEmeterRealtime === 'function') {
        const emeter = await this.device.getEmeterRealtime();
        return emeter.power;
      } else {
        this.log.debug('Device does not support power monitoring');
        return 0;
      }
    } catch (error) {
      this.markDisconnected(error);
      return 0;
    }
  }

  // Method to monitor power state changes
  startPowerMonitoring(callback: (inUse: boolean) => void, interval: number = 5000) {
    this.log.info('Starting TP-Link power monitoring with interval:', interval, 'ms');
    setInterval(async () => {
      try {
        this.log.debug('TP-Link monitoring: Getting inUse state...');
        const inUse = await this.getInUseState();
        this.log.debug('TP-Link monitoring: inUse state:', inUse);
        callback(inUse);
      } catch (error) {
        this.log.error('Error in power monitoring:', error);
      }
    }, interval);
  }

  /**
   * Ensure TP-Link plug is powered ON before sending IR commands
   * Returns true if plug is ON or was successfully turned ON
   */
  async ensurePlugIsOn(): Promise<boolean> {
    try {
      if (!(await this.ensureDevice())) {
        this.log.error('TP-Link device not initialized');
        return false;
      }

      // Check current power state
      const currentState = await this.device.getPowerState();
      this.log.info('TP-Link current power state:', currentState);

      if (currentState) {
        this.log.info('TP-Link plug is already ON - ready for IR commands');
        return true;
      }

      // Plug is OFF, turn it ON
      this.log.info('TP-Link plug is OFF - turning it ON...');
      await this.device.setPowerState(true);
      
      // Wait a moment for the plug to turn on
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      // Verify it's now ON
      const newState = await this.device.getPowerState();
      if (newState) {
        this.log.info('TP-Link plug successfully turned ON');
        return true;
      } else {
        this.log.error('Failed to turn ON TP-Link plug');
        return false;
      }

    } catch (error) {
      this.markDisconnected(error);
      return false;
    }
  }
}
