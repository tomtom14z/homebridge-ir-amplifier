export type IrBackendName = 'broadlink' | 'gpio' | 'auto';

export interface IrCommandsConfig {
  power: string;
  powerOn?: string;
  powerOff?: string;
  source: string;
  volumeUp: string;
  volumeDown: string;
  mute?: string;
  menu?: string;
  up?: string;
  down?: string;
  left?: string;
  right?: string;
  enter?: string;
  soundField?: string;
  inputNext?: string;
  setup?: string;
  clear?: string;
}

export interface GpioIrConfig {
  device?: string;
  carrierHz?: number;
}

export type CameraBackend = 'http' | 'rpicam';

export interface CropPoint {
  x: number;
  y: number;
}

/** Normalized crop (0–1) on the camera sensor / frame, same as rpicam --roi. */
export interface CameraRoi {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * Free quadrilateral, fractions of the photo.
   * Order is the upright display: top-left, top-right, bottom-right, bottom-left.
   */
  corners?: CropPoint[];
}

export interface IRAmplifierConfig {
  irBackend?: IrBackendName;
  irCommands?: IrCommandsConfig;
  gpio?: GpioIrConfig;
  broadlink?: {
    host?: string;
    mac?: string;
    commands?: IrCommandsConfig;
  };
  volumeInit?: {
    enabled: boolean;
    maxVolumeSteps: number;
    startupVolume: number;
    delayBetweenSteps: number;
  };
  volume?: {
    ampMin?: number;
    ampMax?: number;
    /** Niveau afficheur visé au démarrage, après une lecture. Absent = ne pas y toucher. */
    baseLevel?: number;
  };
  powerOnEnhancements?: {
    autoHDMI1: boolean;
    tplinkPowerCheck: boolean;
    tplinkPowerOnDelay: number;
    disableAutoPowerOn?: boolean;
  };
  tplink: {
    host: string;
  };
  /** Page locale pour cadrer la photo et envoyer les touches IR depuis un téléphone. */
  panel?: {
    enabled?: boolean;
    port?: number;
  };
  ocr?: {
    enabled?: boolean;
    backend?: CameraBackend;
    cameraUrl?: string;
    checkInterval?: number;
    snapshotDir?: string;
    saveSnapshots?: boolean;
    debugSnapshots?: boolean;
    width?: number;
    height?: number;
    roi?: CameraRoi;
    /** Wait this long after the last volume IR before capturing. 0 = disable. */
    captureAfterVolumeMs?: number;
    captureFrames?: number;
    captureFrameGapMs?: number;
    /** Run Tesseract/templates. Off by default — capture-only is enough to debug. */
    recognize?: boolean;
    /** Legacy continuous polling. Off by default. */
    periodic?: boolean;
  };
}

export type PowerState = 'off' | 'standby' | 'on' | 'unknown';

export type AudioMode =
  | 'STEREO'
  | 'NATURAL_SURROUND'
  | 'PLII_MUSIC'
  | 'PLII_MOVIE'
  | 'DOLBY_DIGITAL'
  | 'DTS'
  | 'PCM'
  | 'AUTO_MOVIE'
  | string;

export type AudioFormat =
  | 'PCM_2_0'
  | 'DOLBY_DIGITAL'
  | 'DTS'
  | 'UNKNOWN'
  | string;

export interface AmplifierStateSnapshot {
  power: PowerState;
  requestedVolume?: number;
  estimatedVolume?: number;
  actualVolume?: number;
  lastConfirmedVolume?: number;
  volumeConfidence?: number;
  muted?: boolean;
  requestedMode?: AudioMode;
  actualMode?: AudioMode;
  inputFormat?: AudioFormat;
  displayState?: string;
  lastIrCommand?: string;
  lastCecCommand?: string;
  lastCameraRead?: Date;
  lastConfirmedVolumeAt?: Date;
  lastConfirmedModeAt?: Date;
}
