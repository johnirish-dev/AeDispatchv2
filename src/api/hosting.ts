// Where the app listens. It speaks plain HTTP, so anything but this computer is allowed only when
// the settings say that HTTPS is in front of it.

const THIS_COMPUTER = ["127.0.0.1", "localhost", "::1"];

export function listenSettings(env: NodeJS.ProcessEnv): { host: string; https: boolean } {
  const host = env.HOST?.trim() || "127.0.0.1";
  const https = env.BEHIND_HTTPS === "on";
  if (!THIS_COMPUTER.includes(host) && !https) {
    throw new Error(`HOST=${host} would send passwords over the network unprotected. Leave HOST empty, or put the app behind HTTPS and set BEHIND_HTTPS=on.`);
  }
  return { host, https };
}
