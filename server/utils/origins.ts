import { networkInterfaces } from "node:os";

/** This machine's non-internal IPv4 addresses, e.g. 192.168.1.10. */
export const lanAddresses = (): string[] =>
  Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && a.family === "IPv4" && !a.internal)
    .map((a) => a!.address);

/**
 * Browser origins the API and socket server accept: CLIENT_URL, any extra
 * MOBILE_ORIGINS, and in development the web app's port on each LAN address,
 * so a phone on the same network can open http://<this machine>:3000.
 */
export const buildAllowedOrigins = ({
  clientUrl,
  extra,
  development,
  addresses,
}: {
  clientUrl: string;
  extra: string;
  development: boolean;
  addresses: string[];
}): string[] => {
  const origins = [clientUrl, ...extra.split(",").map((o) => o.trim())];
  if (development) {
    const client = new URL(clientUrl);
    const port = client.port ? `:${client.port}` : "";
    for (const address of addresses) origins.push(`${client.protocol}//${address}${port}`);
  }
  return [...new Set(origins.filter(Boolean))];
};
