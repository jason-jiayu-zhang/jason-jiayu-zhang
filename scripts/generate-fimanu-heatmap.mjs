import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SLUG = 'jason';
const DAYS = 365;
const TIMEZONE = 'America/Los_Angeles';
const API_URL = `https://fimanu.com/api/public/${SLUG}/activity?days=${DAYS}`;

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUTPUT_PATH = resolve(__dirname, '..', 'assets', 'fimanu-heatmap.svg');

const PALETTE = {
  cardBg: '#1c2035',
  cardBorder: '#3d4268',
  divider: '#3d4268',
  cream: '#eeebe2',
  sand: '#cfccbb',
  peri: '#95a0da',
  empty: '#282d49',
  levels: ['#282d49', '#4d5584', '#646d9c', '#95a0da', '#eeebe2'],
};

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDateInTz(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function parseUtcNoon(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}

function addDays(date, offset) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + offset);
  return next;
}

function toIsoDate(date) {
  return date.toISOString().slice(0, 10);
}

function computeThresholds(dailyTotals, dates) {
  const nonZero = dates
    .map((d) => dailyTotals[d] ?? 0)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);

  if (nonZero.length < 4) {
    return [1, 3, 6];
  }

  const quantile = (q) => nonZero[Math.min(nonZero.length - 1, Math.floor((nonZero.length - 1) * q))];
  let t1 = Math.max(1, quantile(0.25));
  let t2 = Math.max(t1 + 1, quantile(0.5));
  let t3 = Math.max(t2 + 1, quantile(0.8));

  const maxVal = nonZero[nonZero.length - 1];
  if (maxVal <= 3) {
    return [1, 2, 3];
  }
  return [t1, t2, t3];
}

function getLevel(count, [t1, t2, t3]) {
  if (!count || count <= 0) return 0;
  if (count <= t1) return 1;
  if (count <= t2) return 2;
  if (count <= t3) return 3;
  return 4;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function renderSvg(data) {
  const tz = typeof data.tz === 'string' && data.tz ? data.tz : TIMEZONE;
  const dailyTotals = data.dailyTotals && typeof data.dailyTotals === 'object' ? data.dailyTotals : {};
  const filesCount = Array.isArray(data.files) ? data.files.length : 0;

  const todayStr = formatDateInTz(new Date(), tz);
  const todayDate = parseUtcNoon(todayStr);
  const startDate = addDays(todayDate, -(DAYS - 1));

  const dates = [];
  for (let i = 0; i < DAYS; i += 1) {
    dates.push(toIsoDate(addDays(startDate, i)));
  }

  const startDow = startDate.getUTCDay(); // 0 = Sun .. 6 = Sat
  const totalSlots = startDow + DAYS;
  const numWeeks = Math.ceil(totalSlots / 7);

  const thresholds = computeThresholds(dailyTotals, dates);

  let activeDays = 0;
  let computedTotal = 0;
  for (const d of dates) {
    const val = Number(dailyTotals[d] ?? 0);
    if (val > 0) {
      activeDays += 1;
      computedTotal += val;
    }
  }
  const totalEdits = typeof data.totalEdits === 'number' ? data.totalEdits : computedTotal;

  // Grid geometry inside 900x220 viewBox
  const cellSize = 11.8;
  const gap = 3.2;
  const step = cellSize + gap; // 15.0
  const gridWidth = numWeeks * step - gap;
  const gridX = Math.round(((900 - 34 - gridWidth) / 2 + 22) * 10) / 10; // balanced left gutter for weekday labels
  const gridY = 82;

  // Month labels above columns where a new month begins
  const monthLabels = [];
  let lastMonth = -1;
  let lastLabelCol = -10;
  for (let i = 0; i < dates.length; i += 1) {
    const dateObj = parseUtcNoon(dates[i]);
    const month = dateObj.getUTCMonth();
    const slot = startDow + i;
    const col = Math.floor(slot / 7);
    if (month !== lastMonth) {
      if (col - lastLabelCol >= 3) {
        monthLabels.push({
          x: (gridX + col * step).toFixed(1),
          label: MONTH_NAMES[month],
        });
        lastLabelCol = col;
      }
      lastMonth = month;
    }
  }

  // Cells
  const cellElements = [];
  for (let i = 0; i < dates.length; i += 1) {
    const dateStr = dates[i];
    const count = Number(dailyTotals[dateStr] ?? 0);
    const level = getLevel(count, thresholds);
    const fill = PALETTE.levels[level];
    const slot = startDow + i;
    const col = Math.floor(slot / 7);
    const row = slot % 7;
    const x = (gridX + col * step).toFixed(1);
    const y = (gridY + row * step).toFixed(1);
    const unit = count === 1 ? 'edit' : 'edits';

    cellElements.push(
      `      <rect x="${x}" y="${y}" width="${cellSize}" height="${cellSize}" rx="2.4" fill="${fill}"><title>${escapeXml(dateStr)}: ${count} ${unit}</title></rect>`
    );
  }

  const weekdayLabels = [
    { row: 1, text: 'Mon' },
    { row: 3, text: 'Wed' },
    { row: 5, text: 'Fri' },
  ];

  const statsText = `${totalEdits.toLocaleString('en-US')} EDITS  ·  ${activeDays} ACTIVE DAYS  ·  ${filesCount} FILES`;

  const legendStartX = 762;
  const legendY = 191;
  const legendSwatches = PALETTE.levels
    .map(
      (color, idx) =>
        `    <rect x="${(legendStartX + 34 + idx * 14).toFixed(1)}" y="${legendY}" width="10" height="10" rx="2" fill="${color}"/>`
    )
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 220" width="900" height="220" role="img" aria-label="Jason Zhang 365-Day Figma Activity Heatmap (${totalEdits.toLocaleString('en-US')} edits across ${activeDays} active days)">
  <defs>
    <clipPath id="heatmap-clip">
      <rect x="0.5" y="0.5" width="899" height="219" rx="10"/>
    </clipPath>
  </defs>

  <g clip-path="url(#heatmap-clip)">
    <!-- Alpine Night Card -->
    <rect x="0" y="0" width="900" height="220" fill="${PALETTE.cardBg}"/>

    <!-- Subtle top-right alpine ridge accent -->
    <path d="M560 58L640 24L694 44L752 14L818 42L862 26L900 46L900 58Z" fill="${PALETTE.peri}" opacity="0.08"/>

    <!-- Header bar -->
    <text x="32" y="25" fill="${PALETTE.peri}" font-family="'SFMono-Regular', ui-monospace, Menlo, Monaco, Consolas, monospace" font-size="9.5" font-weight="600" letter-spacing="1.8">FIMANU.COM · FIGMA ACTIVITY</text>
    <text x="32" y="45" fill="${PALETTE.cream}" font-family="'Satoshi', -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif" font-size="16" font-weight="700" letter-spacing="-0.2">365-Day Design Heatmap</text>
    <text x="868" y="44" text-anchor="end" fill="${PALETTE.sand}" font-family="'SFMono-Regular', ui-monospace, Menlo, Monaco, Consolas, monospace" font-size="10" letter-spacing="1.2" opacity="0.92">${escapeXml(statsText)}</text>

    <!-- Header divider -->
    <line x1="32" y1="57" x2="868" y2="57" stroke="${PALETTE.divider}" stroke-width="1" opacity="0.65"/>

    <!-- Month labels -->
${monthLabels
  .map(
    (m) =>
      `    <text x="${m.x}" y="74" fill="${PALETTE.sand}" font-family="'SFMono-Regular', ui-monospace, Menlo, Monaco, Consolas, monospace" font-size="9.5" opacity="0.78">${escapeXml(m.label)}</text>`
  )
  .join('\n')}

    <!-- Weekday labels -->
${weekdayLabels
  .map(
    (w) =>
      `    <text x="${(gridX - 8).toFixed(1)}" y="${(gridY + w.row * step + 9.2).toFixed(1)}" text-anchor="end" fill="${PALETTE.sand}" font-family="'SFMono-Regular', ui-monospace, Menlo, Monaco, Consolas, monospace" font-size="9.5" opacity="0.68">${w.text}</text>`
  )
  .join('\n')}

    <!-- 365-Day Heatmap Cells -->
    <g>
${cellElements.join('\n')}
    </g>

    <!-- Footer meta & legend -->
    <text x="32" y="200" fill="${PALETTE.sand}" font-family="'SFMono-Regular', ui-monospace, Menlo, Monaco, Consolas, monospace" font-size="9.5" letter-spacing="1.2" opacity="0.68">SYNCED VIA FIMANU.COM  ·  UPDATED ${escapeXml(todayStr)}</text>
    <text x="${legendStartX + 28}" y="200" text-anchor="end" fill="${PALETTE.sand}" font-family="'SFMono-Regular', ui-monospace, Menlo, Monaco, Consolas, monospace" font-size="9.5" opacity="0.68">Less</text>
${legendSwatches}
    <text x="${legendStartX + 108}" y="200" fill="${PALETTE.sand}" font-family="'SFMono-Regular', ui-monospace, Menlo, Monaco, Consolas, monospace" font-size="9.5" opacity="0.68">More</text>
  </g>

  <!-- Card border -->
  <rect x="0.5" y="0.5" width="899" height="219" rx="10" fill="none" stroke="${PALETTE.cardBorder}" stroke-width="1"/>
</svg>
`;
}

async function main() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  let response;
  try {
    response = await fetch(API_URL, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    throw new Error(`Fimanu API returned HTTP ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  if (!data || typeof data.dailyTotals !== 'object') {
    throw new Error('Unexpected Fimanu API payload: missing dailyTotals');
  }

  const svg = renderSvg(data);
  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, svg, 'utf8');

  const activeCount = Object.values(data.dailyTotals).filter((n) => Number(n) > 0).length;
  console.log(`Generated ${OUTPUT_PATH} (${data.totalEdits} edits, ${activeCount} active days)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
