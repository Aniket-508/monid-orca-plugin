// Device-flow OAuth for desktop plugins (no loopback callback, works on remote daemons).

export interface DeviceCodeResponse {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface TokenResponse {
  token: string;
  refreshToken?: string;
}

export async function startDeviceFlow(baseUrl: string): Promise<DeviceCodeResponse> {
  // TODO: POST {baseUrl}/device/code -> { deviceCode, userCode, verificationUri, ... }
  throw new Error("Not implemented");
}

export async function pollForToken(baseUrl: string, deviceCode: string): Promise<TokenResponse> {
  // TODO: POST {baseUrl}/device/token until success or expiry.
  throw new Error("Not implemented");
}
