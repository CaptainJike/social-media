// Adapted from infinite-canvas v1.1.0, Copyright (c) 2026 basketikun, MIT. See vendor/infinite-canvas/NOTICE.md.
export function readPlanSteps(input) {
    if (!input || typeof input !== "object" || !("steps" in input)) return [];
    const steps = input.steps;
    if (!Array.isArray(steps)) return [];
    return steps.flatMap((step) => {
        if (!step || typeof step !== "object") return [];
        const { title, status } = step;
        if (typeof title !== "string" || !title.trim()) return [];
        return [{ title: title.trim(), status: status === "completed" ? "completed" : status === "in_progress" ? "in_progress" : "pending" }];
    });
}

// Continue only after all the current turn's approval or generation cards have settled.
export function canContinue(items) {
    return !items.some((item) => item.role === "tool" && (item.status === "waiting" || item.status === "generating"));
}

export function channelModelNames(data, format) {
    const names = format === "gemini" ? (data.models || []).map((item) => item.name?.replace(/^models\//, "")) : (data.data || []).map((item) => item.id);
    return names.filter((name) => Boolean(name)).sort((a, b) => a.localeCompare(b));
}
