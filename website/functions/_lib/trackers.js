/**
 * Hand-made list of common web tracker, ad-network, social-pixel, and
 * session-replay domains (VeritasVPN's own list, plan v2 A3b).
 */

export const TRACKERS = {
  // Analytics & tag managers
  "google-analytics.com": { name: "Google Analytics", category: "analytics" },
  "analytics.google.com": { name: "Google Analytics", category: "analytics" },
  "googletagmanager.com": { name: "Google Tag Manager", category: "tag_manager" },
  "mixpanel.com": { name: "Mixpanel", category: "analytics" },
  "segment.com": { name: "Segment", category: "analytics" },
  "segment.io": { name: "Segment", category: "analytics" },
  "amplitude.com": { name: "Amplitude", category: "analytics" },
  "heapanalytics.com": { name: "Heap", category: "analytics" },
  "heap.io": { name: "Heap", category: "analytics" },
  "clarity.ms": { name: "Microsoft Clarity", category: "replay" },
  "scorecardresearch.com": { name: "Comscore", category: "analytics" },
  "quantserve.com": { name: "Quantcast", category: "analytics" },
  "chartbeat.com": { name: "Chartbeat", category: "analytics" },
  "chartbeat.net": { name: "Chartbeat", category: "analytics" },
  "omtrdc.net": { name: "Adobe Analytics", category: "analytics" },
  "2o7.net": { name: "Adobe Analytics", category: "analytics" },
  "demdex.net": { name: "Adobe Audience Manager", category: "advertising" },
  "mc.yandex.ru": { name: "Yandex Metrica", category: "analytics" },
  "hs-analytics.net": { name: "HubSpot", category: "analytics" },
  "hs-scripts.com": { name: "HubSpot", category: "analytics" },
  "hsadspixel.net": { name: "HubSpot Ads", category: "advertising" },
  "munchkin.marketo.net": { name: "Marketo", category: "analytics" },
  "pardot.com": { name: "Salesforce Pardot", category: "analytics" },
  "nr-data.net": { name: "New Relic", category: "analytics" },
  "newrelic.com": { name: "New Relic", category: "analytics" },

  // Advertising & ad exchanges
  "doubleclick.net": { name: "Google DoubleClick", category: "advertising" },
  "googlesyndication.com": { name: "Google Ads", category: "advertising" },
  "googleadservices.com": { name: "Google Ads", category: "advertising" },
  "adservice.google.com": { name: "Google Ads", category: "advertising" },
  "amazon-adsystem.com": { name: "Amazon Ads", category: "advertising" },
  "criteo.com": { name: "Criteo", category: "advertising" },
  "criteo.net": { name: "Criteo", category: "advertising" },
  "taboola.com": { name: "Taboola", category: "advertising" },
  "outbrain.com": { name: "Outbrain", category: "advertising" },
  "adnxs.com": { name: "Xandr (AppNexus)", category: "advertising" },
  "rubiconproject.com": { name: "Magnite (Rubicon)", category: "advertising" },
  "pubmatic.com": { name: "PubMatic", category: "advertising" },
  "openx.net": { name: "OpenX", category: "advertising" },
  "casalemedia.com": { name: "Index Exchange", category: "advertising" },
  "adsrvr.org": { name: "The Trade Desk", category: "advertising" },
  "rlcdn.com": { name: "LiveRamp", category: "advertising" },
  "bluekai.com": { name: "Oracle BlueKai", category: "advertising" },
  "krxd.net": { name: "Salesforce Krux", category: "advertising" },
  "exelator.com": { name: "Nielsen eXelate", category: "advertising" },
  "sharethrough.com": { name: "Sharethrough", category: "advertising" },
  "adroll.com": { name: "AdRoll", category: "advertising" },
  "bidswitch.net": { name: "BidSwitch", category: "advertising" },
  "mathtag.com": { name: "MediaMath", category: "advertising" },
  "tapad.com": { name: "Tapad", category: "advertising" },
  "bat.bing.com": { name: "Microsoft Ads", category: "advertising" },

  // Social tracking pixels
  "connect.facebook.net": { name: "Meta Pixel", category: "social" },
  "facebook.com": { name: "Meta", category: "social" },
  "analytics.tiktok.com": { name: "TikTok Pixel", category: "social" },
  "ads-twitter.com": { name: "X Ads", category: "social" },
  "t.co": { name: "X Tracking", category: "social" },
  "snap.licdn.com": { name: "LinkedIn Insight", category: "social" },
  "px.ads.linkedin.com": { name: "LinkedIn Ads", category: "social" },
  "ct.pinterest.com": { name: "Pinterest Tag", category: "social" },
  "sc-static.net": { name: "Snap Pixel", category: "social" },
  "tr.snapchat.com": { name: "Snap Pixel", category: "social" },
  "alb.reddit.com": { name: "Reddit Pixel", category: "social" },

  // Session replay
  "hotjar.com": { name: "Hotjar", category: "replay" },
  "fullstory.com": { name: "FullStory", category: "replay" },
  "mouseflow.com": { name: "Mouseflow", category: "replay" },
  "crazyegg.com": { name: "Crazy Egg", category: "replay" },
  "luckyorange.com": { name: "Lucky Orange", category: "replay" },
  "logrocket.io": { name: "LogRocket", category: "replay" },
  "smartlook.com": { name: "Smartlook", category: "replay" },
};

const MULTI_PART_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk",
  "com.au", "net.au", "org.au",
  "com.br", "net.br", "org.br",
  "com.py", "org.py", "net.py", "gov.py",
  "com.ar", "com.mx", "com.es", "com.co", "com.pe", "com.uy",
  "co.jp", "ne.jp", "or.jp", "co.kr", "co.nz", "co.za", "co.in",
]);

/** Return the approximate registrable domain (eTLD+1) for first- vs third-party grouping. */
export function registrableDomain(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const lastTwo = parts.slice(-2).join(".");
  if (MULTI_PART_SUFFIXES.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

export function isSameSite(hostA, hostB) {
  return registrableDomain(hostA) === registrableDomain(hostB);
}

/** Match a hostname (or any parent suffix) against the hand-made tracker list. */
export function matchTracker(hostname) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  const parts = host.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join(".");
    if (candidate in TRACKERS) {
      return { domain: candidate, ...TRACKERS[candidate] };
    }
  }
  return null;
}
