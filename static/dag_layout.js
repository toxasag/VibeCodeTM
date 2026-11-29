/**
 * Cursor Canvas DAG Layout Engine & Pipeline Renderer
 * Extracted and ported from /Applications/Cursor.app (agent-sdk canvas-runtime)
 * Pure layout math for directed acyclic graphs with 3-color DFS cycle detection.
 */

const DEFAULT_NODE_W = 160;
const DEFAULT_NODE_H = 44;
const DEFAULT_RANK_GAP = 54;
const DEFAULT_NODE_GAP = 36;
const DEFAULT_PAD = 20;

function findBackEdges(nodeIds, edges, nodeSet) {
    const adj = new Map();
    for (const id of nodeIds) adj.set(id, []);
    for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (nodeSet.has(e.from) && nodeSet.has(e.to)) {
            adj.get(e.from).push({ to: e.to, idx: i });
        }
    }
    const color = new Map();
    for (const id of nodeIds) color.set(id, 0); // 0=unvisited, 1=visiting, 2=visited
    const backEdgeIndices = new Set();

    function dfs(u) {
        color.set(u, 1);
        for (const { to, idx } of adj.get(u) || []) {
            const c = color.get(to);
            if (c === 1) {
                backEdgeIndices.add(idx); // Back-edge detected!
            } else if (c === 0) {
                dfs(to);
            }
        }
        color.set(u, 2);
    }

    for (const id of nodeIds) {
        if (color.get(id) === 0) dfs(id);
    }
    return backEdgeIndices;
}

function computeAnchors(sourceNode, targetNode, width, height, isHorizontal, isBackEdge) {
    if (isHorizontal) {
        const toRight = targetNode.x >= sourceNode.x + width;
        const toLeft = sourceNode.x >= targetNode.x + width;
        if (toRight || (isBackEdge && !toLeft)) {
            return { sourceX: sourceNode.x + width, sourceY: sourceNode.y + height / 2, targetX: targetNode.x, targetY: targetNode.y + height / 2 };
        } else if (toLeft || isBackEdge) {
            return { sourceX: sourceNode.x, sourceY: sourceNode.y + height / 2, targetX: targetNode.x + width, targetY: targetNode.y + height / 2 };
        } else {
            return { sourceX: sourceNode.x + width / 2, sourceY: sourceNode.y + (targetNode.y > sourceNode.y ? height : 0), targetX: targetNode.x + width / 2, targetY: targetNode.y + (targetNode.y > sourceNode.y ? 0 : height) };
        }
    }
    const toBottom = targetNode.y >= sourceNode.y + height;
    const toTop = sourceNode.y >= targetNode.y + height;
    if (toBottom || (isBackEdge && !toTop)) {
        return { sourceX: sourceNode.x + width / 2, sourceY: sourceNode.y + height, targetX: targetNode.x + width / 2, targetY: targetNode.y };
    } else if (toTop || isBackEdge) {
        return { sourceX: sourceNode.x + width / 2, sourceY: sourceNode.y, targetX: targetNode.x + width / 2, targetY: targetNode.y + height };
    } else {
        return { sourceX: sourceNode.x + (targetNode.x > sourceNode.x ? width : 0), sourceY: sourceNode.y + height / 2, targetX: targetNode.x, targetY: targetNode.y + height / 2 };
    }
}

function computeDAGLayout(options) {
    const {
        nodes = [],
        edges = [],
        direction = "horizontal",
        nodeWidth = DEFAULT_NODE_W,
        nodeHeight = DEFAULT_NODE_H,
        rankGap = DEFAULT_RANK_GAP,
        nodeGap = DEFAULT_NODE_GAP,
        padding = DEFAULT_PAD
    } = options;

    const isHorizontal = direction === "horizontal";
    const nodeIds = nodes.map(n => n.id);
    const nodeSet = new Set(nodeIds);
    const backEdgeIndices = findBackEdges(nodeIds, edges, nodeSet);

    // Build DAG adjacency without back-edges for ranking
    const adj = new Map();
    const inDegree = new Map();
    for (const id of nodeIds) {
        adj.set(id, []);
        inDegree.set(id, 0);
    }
    for (let i = 0; i < edges.length; i++) {
        if (backEdgeIndices.has(i)) continue;
        const e = edges[i];
        if (nodeSet.has(e.from) && nodeSet.has(e.to)) {
            adj.get(e.from).push(e.to);
            inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1);
        }
    }

    // Topological rank assignment
    const ranks = new Map();
    const queue = [];
    for (const id of nodeIds) {
        if ((inDegree.get(id) || 0) === 0) {
            ranks.set(id, 0);
            queue.push(id);
        }
    }
    if (queue.length === 0 && nodes.length > 0) {
        ranks.set(nodeIds[0], 0);
        queue.push(nodeIds[0]);
    }

    let ptr = 0;
    while (ptr < queue.length) {
        const u = queue[ptr++];
        const r = ranks.get(u);
        for (const v of adj.get(u) || []) {
            const existingRank = ranks.get(v);
            if (existingRank === undefined || r + 1 > existingRank) {
                ranks.set(v, r + 1);
                queue.push(v);
            }
        }
    }
    for (const id of nodeIds) {
        if (!ranks.has(id)) ranks.set(id, 0);
    }

    // Group by ranks
    const rankGroups = new Map();
    for (const id of nodeIds) {
        const r = ranks.get(id);
        if (!rankGroups.has(r)) rankGroups.set(r, []);
        rankGroups.get(r).push(id);
    }

    const maxRank = Math.max(...ranks.values(), 0);
    const layoutNodes = [];
    const nodeLookup = new Map();

    let offset = padding;
    for (let r = 0; r <= maxRank; r++) {
        const group = rankGroups.get(r) || [];
        for (let i = 0; i < group.length; i++) {
            const nodeData = nodes.find(n => n.id === group[i]) || { id: group[i] };
            const n = {
                ...nodeData,
                id: group[i],
                rank: r,
                order: i,
                x: isHorizontal ? offset : padding + i * (nodeWidth + nodeGap),
                y: isHorizontal ? padding + i * (nodeHeight + nodeGap) : offset
            };
            layoutNodes.push(n);
            nodeLookup.set(n.id, n);
        }
        offset += (isHorizontal ? nodeWidth : nodeHeight) + rankGap;
    }

    // Center nodes in ranks
    const rankSizes = new Map();
    for (let r = 0; r <= maxRank; r++) {
        const group = rankGroups.get(r) || [];
        const count = group.length;
        const size = isHorizontal ? count * nodeHeight + (count - 1) * nodeGap : count * nodeWidth + (count - 1) * nodeGap;
        rankSizes.set(r, size);
    }
    const maxSize = Math.max(...rankSizes.values(), 0);
    for (const n of layoutNodes) {
        const pad = (maxSize - (rankSizes.get(n.rank) || 0)) / 2;
        if (isHorizontal) n.y += pad;
        else n.x += pad;
    }

    // Compute edge coordinates
    const layoutEdges = [];
    for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        const src = nodeLookup.get(e.from);
        const tgt = nodeLookup.get(e.to);
        if (!src || !tgt) continue;
        const isBackEdge = backEdgeIndices.has(i);
        const anchors = computeAnchors(src, tgt, nodeWidth, nodeHeight, isHorizontal, isBackEdge);
        layoutEdges.push({
            from: e.from,
            to: e.to,
            label: e.label || "",
            ...anchors,
            isBackEdge
        });
    }

    const maxX = Math.max(...layoutNodes.map(n => n.x + nodeWidth), 0);
    const maxY = Math.max(...layoutNodes.map(n => n.y + nodeHeight), 0);

    return {
        nodes: layoutNodes,
        edges: layoutEdges,
        direction,
        width: maxX + padding,
        height: maxY + padding
    };
}

/**
 * Standard Multi-Agent Pipeline Nodes & Graph
 */
function getStandardPipelineGraph(activeStepName = "planning") {
    const nodes = [
        { id: "planning", label: "1. Grill-me & Spec", icon: "📋", status: "completed" },
        { id: "worktree", label: "2. Git Worktree", icon: "🌿", status: "completed" },
        { id: "codegen", label: "3. Agent Codegen", icon: "⚡", status: "active" },
        { id: "testing", label: "4. Shadow Test & Lint", icon: "🧪", status: "pending" },
        { id: "merge", label: "5. Auto-Merge Main", icon: "🚀", status: "pending" }
    ];

    const edges = [
        { from: "planning", to: "worktree" },
        { from: "worktree", to: "codegen" },
        { from: "codegen", to: "testing" },
        { from: "testing", to: "merge" },
        // Back-edge cycle for Shadow Auto-Fix loop:
        { from: "testing", to: "codegen", label: "Shadow Auto-Fix" }
    ];

    // Mark statuses according to active step
    const stepOrder = ["planning", "worktree", "codegen", "testing", "merge"];
    const activeIdx = stepOrder.indexOf(activeStepName);

    for (let i = 0; i < nodes.length; i++) {
        if (i < activeIdx) nodes[i].status = "completed";
        else if (i === activeIdx) nodes[i].status = "active";
        else nodes[i].status = "pending";
    }

    return { nodes, edges };
}

/**
 * Renders the Pipeline DAG directly into a DOM container using SVG + HTML
 */
function renderDAGPipeline(containerId, activeStepName = "codegen") {
    const container = document.getElementById(containerId);
    if (!container) return;

    const { nodes, edges } = getStandardPipelineGraph(activeStepName);
    const layout = computeDAGLayout({
        nodes,
        edges,
        direction: "horizontal",
        nodeWidth: 165,
        nodeHeight: 46,
        rankGap: 48,
        nodeGap: 24,
        padding: 16
    });

    let svgHtml = `<svg class="absolute inset-0 w-full h-full pointer-events-none" style="z-index: 1;">
        <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#6366f1"/>
            </marker>
            <marker id="arrow-back" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1.5 L 8 5 L 0 8.5 z" fill="#f59e0b"/>
            </marker>
        </defs>`;

    for (const e of layout.edges) {
        if (e.isBackEdge) {
            // Curved dashed arc above nodes for Shadow Auto-Fix cycle
            const midY = Math.min(e.sourceY, e.targetY) - 34;
            svgHtml += `<path d="M ${e.sourceX} ${e.sourceY} Q ${(e.sourceX + e.targetX)/2} ${midY} ${e.targetX} ${e.targetY}" 
                fill="none" stroke="#f59e0b" stroke-width="1.8" stroke-dasharray="4,4" marker-end="url(#arrow-back)"/>
                <text x="${(e.sourceX + e.targetX)/2}" y="${midY + 4}" fill="#f59e0b" font-size="9" font-family="JetBrains Mono, monospace" text-anchor="middle">↺ Auto-Fix</text>`;
        } else {
            svgHtml += `<line x1="${e.sourceX}" y1="${e.sourceY}" x2="${e.targetX - 2}" y2="${e.targetY}" 
                stroke="#4f46e5" stroke-width="2" marker-end="url(#arrow)"/>`;
        }
    }
    svgHtml += `</svg>`;

    let nodesHtml = '';
    for (const n of layout.nodes) {
        let borderClass = 'border-[rgba(255,255,255,0.08)] bg-[#141622] text-gray-400';
        let badge = '<span class="w-1.5 h-1.5 rounded-full bg-gray-500"></span>';

        if (n.status === 'completed') {
            borderClass = 'border-emerald-500/40 bg-emerald-950/20 text-emerald-300';
            badge = '<span class="text-emerald-400 text-[10px]">✓</span>';
        } else if (n.status === 'active') {
            borderClass = 'border-indigo-500 bg-[#241f47] text-white shadow-lg shadow-indigo-500/20 ring-1 ring-indigo-500/50';
            badge = '<span class="w-2 h-2 rounded-full bg-indigo-400 animate-ping"></span>';
        }

        nodesHtml += `
            <div style="position: absolute; left: ${n.x}px; top: ${n.y}px; width: 165px; height: 46px; z-index: 2;"
                 class="rounded-lg border px-2.5 py-1.5 flex items-center justify-between transition-all duration-200 cursor-default select-none ${borderClass}">
                <div class="flex items-center gap-1.5 truncate">
                    <span class="text-sm">${n.icon}</span>
                    <span class="text-[11px] font-medium truncate">${n.label}</span>
                </div>
                <div>${badge}</div>
            </div>
        `;
    }

    container.innerHTML = `
        <div class="relative overflow-x-auto overflow-y-hidden rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#0b0c10] p-2"
             style="height: ${Math.max(layout.height + 10, 110)}px; min-width: ${layout.width + 20}px;">
            ${svgHtml}
            ${nodesHtml}
        </div>
    `;
}

// Export for browser and node environments
if (typeof module !== "undefined" && module.exports) {
    module.exports = { computeDAGLayout, findBackEdges, getStandardPipelineGraph };
}
