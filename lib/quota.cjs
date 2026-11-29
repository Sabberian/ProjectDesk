function windows(value){const buckets=value?.rateLimitsByLimitId||{codex:value?.rateLimits};return Object.values(buckets).filter(Boolean).flatMap(b=>[b.primary,b.secondary]).filter(w=>w&&Number.isFinite(w.usedPercent));}
function low(value,threshold=10){return windows(value).some(w=>100-w.usedPercent<=threshold);}
module.exports={windows,low};
