import { useId } from "react";

// EKO wordmark (Dec 2026). Generated from eko-launch/design/logo-echo; edit there, not here.
// The O carries a cut and a trailing echo; everything uses currentColor.
const VIEWBOX = "0 0 1354 307";
const ECHO =
  "M1064.8,0L1213.8,0C1303.4,0 1353.8,47.5 1353.8,132L1353.8,175C1353.8,259.5 1303.4,307 1213.8,307L1064.8,307C975.2,307 924.8,259.5 924.8,175L924.8,132C924.8,47.5 975.2,0 1064.8,0ZM1074.3,33.8L1204.2,33.8C1269.6,33.8 1307.5,69 1307.5,129.8L1307.5,177.2C1307.5,238 1269.6,273.2 1204.2,273.2L1074.3,273.2C1008.9,273.2 971,238 971,177.2L971,129.8C971,69 1008.9,33.8 1074.3,33.8Z";
const LETTERS_EK =
  "M395,0L395,80L166,80C138,80 118,94 118,115L389,115L389,192L118,192C118,213 138,227 166,227L395,227L395,307L150,307C54,307 0,259.5 0,175L0,132C0,47.5 54,0 150,0ZM444,0L551,0L551,113C566,113 578,110 588,104L718,0L857,0L683,153.5L860,307L718,307L588,203C578,197 566,194 551,194L551,307L444,307Z";
const LETTER_O =
  "M985,0L1134,0C1223.6,0 1274,47.5 1274,132L1274,175C1274,259.5 1223.6,307 1134,307L985,307C895.4,307 845,259.5 845,175L845,132C845,47.5 895.4,0 985,0ZM994.5,33.8L1124.5,33.8C1189.8,33.8 1227.8,69 1227.8,129.8L1227.8,177.2C1227.8,238 1189.8,273.2 1124.5,273.2L994.5,273.2C929.2,273.2 891.2,238 891.2,177.2L891.2,129.8C891.2,69 929.2,33.8 994.5,33.8ZM1001.5,58.2L1117.5,58.2C1165.7,58.2 1194.2,84.3 1194.2,128.2L1194.2,178.8C1194.2,222.7 1165.7,248.8 1117.5,248.8L1001.5,248.8C953.3,248.8 924.8,222.7 924.8,178.8L924.8,128.2C924.8,84.3 953.3,58.2 1001.5,58.2ZM1011,92L1108,92C1132.8,92 1148,104.9 1148,126L1148,181C1148,202.1 1132.8,215 1108,215L1011,215C986.2,215 971,202.1 971,181L971,126C971,104.9 986.2,92 1011,92Z";
const ECHO_KNOCKOUT =
  "M985,0L1134,0C1223.6,0 1274,47.5 1274,132L1274,175C1274,259.5 1223.6,307 1134,307L985,307C895.4,307 845,259.5 845,175L845,132C845,47.5 895.4,0 985,0Z";
const ECHO_GAP = 67.0;

export function EkoWordmark({ height = 16, className }: { height?: number; className?: string }) {
  // One mask per instance, so two wordmarks on screen never share an id.
  const maskId = `eko-echo-${useId().replace(/:/g, "")}`;
  return (
    <svg
      viewBox={VIEWBOX}
      height={height}
      className={className}
      role="img"
      aria-label="EKO"
      style={{ display: "block", width: "auto", flex: "none" }}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="-200" y="-200" width="3200" height="800">
          <rect x="-200" y="-200" width="3200" height="800" fill="#fff" />
          <path
            d={ECHO_KNOCKOUT}
            fill="#000"
            stroke="#000"
            strokeWidth={ECHO_GAP}
            strokeLinejoin="round"
          />
        </mask>
      </defs>
      <path fill="currentColor" fillRule="evenodd" mask={`url(#${maskId})`} d={ECHO} />
      <path fill="currentColor" d={LETTERS_EK} />
      <path fill="currentColor" fillRule="evenodd" d={LETTER_O} />
    </svg>
  );
}
