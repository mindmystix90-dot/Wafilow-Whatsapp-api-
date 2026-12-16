import dns from "dns";
import net from "net";

export interface CustomEndpointNormalizationResult {
  valid: boolean;
  baseUrl: string;
  chatCompletionsUrl: string;
  hostname: string;
  error: string | null;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true }
) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".arpa",
  ".home",
  ".lan",
  ".corp",
];

function parseIPv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

function inIPv4Cidr(ipUint: number, baseIp: string, prefixLen: number): boolean {
  const baseUint = parseIPv4ToUint32(baseIp);
  if (baseUint === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipUint & mask) === (baseUint & mask);
}

function isBlockedIPv4(ip: string): boolean {
  const ipUint = parseIPv4ToUint32(ip);
  if (ipUint === null) return true;

  const blockedCidrs: Array<[string, number]> = [
    ["0.0.0.0", 8], // Current network / unspecified
    ["10.0.0.0", 8], // RFC 1918 private
    ["100.64.0.0", 10], // CGNAT / shared address space
    ["127.0.0.0", 8], // Loopback
    ["169.254.0.0", 16], // Link-local & cloud metadata (AWS/GCP/Azure)
    ["172.16.0.0", 12], // RFC 1918 private
    ["192.0.0.0", 24], // IETF protocol assignments
    ["192.0.2.0", 24], // TEST-NET-1
    ["192.168.0.0", 16], // RFC 1918 private
    ["198.18.0.0", 15], // Benchmarking
    ["198.51.100.0", 24], // TEST-NET-2
    ["203.0.113.0", 24], // TEST-NET-3
    ["224.0.0.0", 4], // Multicast
    ["240.0.0.0", 4], // Reserved & broadcast
  ];

  return blockedCidrs.some(([base, prefix]) => inIPv4Cidr(ipUint, base, prefix));
}

function expandIPv6Groups(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase().split("%")[0];
  if (!net.isIPv6(ip)) return null;

  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (seg: string): number[] | null => {
    if (!seg) return [];
    const tokens = seg.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const ipv4 = parseIPv4ToUint32(tok);
        if (ipv4 === null) return null;
        out.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegmentList(doubleColonParts[0]);
  const right = parseSegmentList(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

function isBlockedIPv6(ip: string): boolean {
  const groups = expandIPv6Groups(ip);
  if (!groups) return true;

  const allZero = groups.every((g) => g === 0);
  if (allZero) return true; // ::

  const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
  if (isLoopback) return true; // ::1

  // IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d)
  const isV4Mapped =
    groups.slice(0, 5).every((g) => g === 0) &&
    (groups[5] === 0xffff || groups[5] === 0x0000);
  if (isV4Mapped) {
    const v4 = `${(groups[6] >> 8) & 0xff}.${groups[6] & 0xff}.${(groups[7] >> 8) & 0xff}.${groups[7] & 0xff}`;
    return isBlockedIPv4(v4);
  }

  // Unique local fc00::/7 (includes fd00::/8 & AWS IPv6 metadata fd00:ec2::254)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;

  // Link-local fe80::/10
  if ((groups[0] & 0xffc0) === 0xfe80) return true;

  // Multicast ff00::/8
  if ((groups[0] & 0xff00) === 0xff00) return true;

  // NAT64 well-known prefix 64:ff9b::/96 & 64:ff9b:1::/48
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) return true;

  // Discard prefix 100::/64
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return true;
  }

  return false;
}

/**
 * Returns true if the supplied IPv4/IPv6 address belongs to loopback, private,
 * link-local, metadata, multicast, or reserved network ranges.
 */
export function isBlockedNetworkAddress(ipOrHost: string): boolean {
  const cleaned = String(ipOrHost || "")
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "");
  const ipType = net.isIP(cleaned);
  if (ipType === 4) return isBlockedIPv4(cleaned);
  if (ipType === 6) return isBlockedIPv6(cleaned);
  return false;
}

/**
 * Validates and normalizes an OpenAI-compatible provider base URL.
 * - Requires HTTPS
 * - Rejects embedded credentials, query params, fragments, localhost, private/link-local IPs,
 *   and internal hostnames to prevent SSRF
 * - Normalizes path cleanly so `/v1` and `/chat/completions` are never duplicated
 */
export function normalizeAndValidateCustomBaseUrl(
  rawUrl?: string | null
): CustomEndpointNormalizationResult {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return {
      valid: false,
      baseUrl: "",
      chatCompletionsUrl: "",
      hostname: "",
      error: "API Base URL is required.",
    };
  }
  if (trimmed.length > 512 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      valid: false,
      baseUrl: "",
      chatCompletionsUrl: "",
      hostname: "",
      error: "API Base URL contains invalid characters or exceeds maximum length.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      baseUrl: "",
      chatCompletionsUrl: "",
      hostname: "",
      error: "API Base URL must be a valid HTTPS URL.",
    };
  }

  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      baseUrl: "",
      chatCompletionsUrl: "",
      hostname: "",
      error: "API Base URL must use HTTPS.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      baseUrl: "",
      chatCompletionsUrl: "",
      hostname: "",
      error: "API Base URL must not embed username or password credentials.",
    };
  }

  if (parsed.search || parsed.hash) {
    return {
      valid: false,
      baseUrl: "",
      chatCompletionsUrl: "",
      hostname: "",
      error: "API Base URL must not include query parameters or URL fragments.",
    };
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const cleanHost = rawHost.replace(/^\[/, "").replace(/\]$/, "");
  if (!cleanHost) {
    return {
      valid: false,
      baseUrl: "",
      chatCompletionsUrl: "",
      hostname: "",
      error: "API Base URL must include a valid public hostname.",
    };
  }

  if (
    BLOCKED_HOSTNAMES.has(cleanHost) ||
    BLOCKED_SUFFIXES.some((suffix) => cleanHost.endsWith(suffix))
  ) {
    return {
      valid: false,
      baseUrl: "",
      chatCompletionsUrl: "",
      hostname: cleanHost,
      error: "Restricted internal or loopback hostnames are not allowed.",
    };
  }

  const ipVersion = net.isIP(cleanHost);
  if (ipVersion !== 0) {
    if (isBlockedNetworkAddress(cleanHost)) {
      return {
        valid: false,
        baseUrl: "",
        chatCompletionsUrl: "",
        hostname: cleanHost,
        error: "Private, loopback, link-local, or cloud metadata IP addresses are not allowed.",
      };
    }
  } else {
    // Public domain must have at least two non-empty labels (blocks single-label hostnames like `redis` or `ollama`)
    const labels = cleanHost.split(".").filter(Boolean);
    if (labels.length < 2 || labels.some((l) => l.length > 63)) {
      return {
        valid: false,
        baseUrl: "",
        chatCompletionsUrl: "",
        hostname: cleanHost,
        error: "API Base URL must target a valid public domain.",
      };
    }
  }

  // Normalize path carefully so /v1 and /chat/completions are never duplicated
  let cleanPath = parsed.pathname.replace(/\/+/g, "/").replace(/\/+$/, "");
  let hadExplicitChatCompletions = false;
  while (/\/chat\/completions$/i.test(cleanPath)) {
    hadExplicitChatCompletions = true;
    cleanPath = cleanPath.replace(/\/chat\/completions$/i, "");
  }
  while (/\/v1\/v1$/i.test(cleanPath)) {
    cleanPath = cleanPath.replace(/\/v1$/i, "");
  }

  let normalizedPath = cleanPath;
  if (!hadExplicitChatCompletions) {
    if (!normalizedPath) {
      normalizedPath = "/v1";
    } else if (!/\/v\d+$/i.test(normalizedPath)) {
      normalizedPath = `${normalizedPath}/v1`;
    }
  }

  const origin = parsed.origin;
  const chatCompletionsUrl = `${origin}${normalizedPath}/chat/completions`;
  const baseUrl =
    hadExplicitChatCompletions && !/\/v\d+$/i.test(normalizedPath)
      ? chatCompletionsUrl
      : `${origin}${normalizedPath}`;

  return {
    valid: true,
    baseUrl,
    chatCompletionsUrl,
    hostname: cleanHost,
    error: null,
  };
}

/**
 * Resolves DNS for a public hostname and rejects if any resolved address is
 * private, loopback, link-local, or metadata (DNS-rebinding SSRF defense).
 */
export async function assertPublicHostnameResolution(
  hostname: string,
  dnsLookup: DnsLookupFn = dns.promises.lookup as unknown as DnsLookupFn
): Promise<void> {
  const cleanHost = String(hostname || "")
    .trim()
    .replace(/^\[/, "")
    .replace(/\]$/, "");

  if (net.isIP(cleanHost) !== 0) {
    if (isBlockedNetworkAddress(cleanHost)) {
      throw new Error("Restricted network IP address blocked.");
    }
    return;
  }

  const records = await dnsLookup(cleanHost, { all: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("Unable to resolve custom AI endpoint hostname.");
  }

  for (const record of records) {
    if (!record?.address || isBlockedNetworkAddress(record.address)) {
      throw new Error("Custom AI endpoint resolved to a restricted network address.");
    }
  }
}

/**
 * Validates custom Model ID strings entered by Super Admin.
 */
export function validateCustomModelId(
  rawModel?: string | null
): { valid: boolean; model: string; error: string | null } {
  const trimmed = String(rawModel || "").trim();
  if (!trimmed) {
    return {
      valid: false,
      model: "",
      error: "Model ID is required for the custom provider.",
    };
  }
  if (trimmed.length > 160 || trimmed.includes("..") || /[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      valid: false,
      model: trimmed,
      error: "Model ID format is invalid.",
    };
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,159}$/.test(trimmed)) {
    return {
      valid: false,
      model: trimmed,
      error: "Model ID contains unsupported characters.",
    };
  }
  return {
    valid: true,
    model: trimmed,
    error: null,
  };
}
