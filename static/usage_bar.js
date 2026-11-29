/**
 * Cursor UsageBar Primitive & Account Quota Component
 * Extracted and ported from /Applications/Cursor.app (agent-sdk canvas-runtime)
 * Proportional segmented progress bar with remainder span and theme tokens.
 */

function renderUsageBar(containerId, options = {}) {
    const container = document.getElementById(containerId);
    if (!container) return;

    const {
        total = 100,
        topLeftLabel = "Квоты и токены",
        topRightLabel = "5 аккаунтов активны",
        segments = [
            { id: "gemini", label: "Gemini Pool", value: 38, color: "#10b981", textColor: "#6ee7b7" }, // emerald
            { id: "claude", label: "Claude/GPT Pool", value: 24, color: "#8b5cf6", textColor: "#c4b5fd" }, // purple
            { id: "reserve", label: "System / Worktrees", value: 8, color: "#f59e0b", textColor: "#fcd34d" } // amber
        ]
    } = options;

    const usedSum = segments.reduce((acc, s) => acc + (s.value > 0 ? s.value : 0), 0);
    const remainder = Math.max(0, total - usedSum);
    const freePercent = Math.round((remainder / total) * 100);

    let segmentsHtml = '';
    let legendHtml = '';

    for (const seg of segments) {
        const pct = Math.max(0, (seg.value / total) * 100);
        if (pct <= 0) continue;

        segmentsHtml += `
            <div style="width: ${pct}%; background-color: ${seg.color};" 
                 class="h-full transition-all duration-300 first:rounded-l-full relative group cursor-pointer"
                 title="${seg.label}: ${seg.value}% (${Math.round(pct)}%)">
            </div>
        `;

        legendHtml += `
            <div class="flex items-center gap-1.5 text-[10px] text-gray-400">
                <span class="w-2 h-2 rounded-full" style="background-color: ${seg.color};"></span>
                <span>${seg.label}</span>
                <span class="font-mono text-gray-300">${seg.value}%</span>
            </div>
        `;
    }

    // Remainder span (free budget)
    if (remainder > 0) {
        segmentsHtml += `
            <div style="width: ${(remainder / total) * 100}%; background-color: rgba(255, 255, 255, 0.08);" 
                 class="h-full transition-all duration-300 last:rounded-r-full"
                 title="Свободный остаток: ${freePercent}%">
            </div>
        `;
        legendHtml += `
            <div class="flex items-center gap-1.5 text-[10px] text-gray-400">
                <span class="w-2 h-2 rounded-full bg-white/20"></span>
                <span>Свободно</span>
                <span class="font-mono text-emerald-400 font-semibold">${freePercent}%</span>
            </div>
        `;
    }

    container.innerHTML = `
        <div class="bg-[#12141c] border border-[rgba(255,255,255,0.06)] rounded-xl p-2.5 space-y-2">
            <!-- Header labels -->
            <div class="flex items-center justify-between text-[11px]">
                <span class="font-medium text-gray-200 flex items-center gap-1.5">
                    <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                    ${topLeftLabel}
                </span>
                <span class="font-mono text-gray-400 text-[10px]">${topRightLabel}</span>
            </div>

            <!-- Segmented Bar -->
            <div class="h-2 w-full bg-[#1e2230] rounded-full overflow-hidden flex gap-[1px]">
                ${segmentsHtml}
            </div>

            <!-- Legend -->
            <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5 border-t border-[rgba(255,255,255,0.04)]">
                ${legendHtml}
            </div>
        </div>
    `;
}

// Export for module/browser
if (typeof module !== "undefined" && module.exports) {
    module.exports = { renderUsageBar };
}
