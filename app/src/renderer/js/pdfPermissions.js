/* The PDF tools use the same authority as notes; every main-process write checks again. */
export function pdfPermissions(ctx) {
  let sequence = 0;
  let policyHash;
  const set = permission => {
    ctx.writable = permission.writable !== false;
    ctx.root.dataset.writable = String(ctx.writable);
    ctx.root.dataset.permission = permission.reason || (permission.readOnly ? 'Read-only for members — administrators may edit the contents' : '');
    ctx.editing?.setWritable(ctx.writable);
    for (const input of ctx.scroll.querySelectorAll('.annotationLayer input, .annotationLayer textarea, .annotationLayer select')) input.disabled = !ctx.writable;
  };
  const refresh = async () => {
    if (!ctx.path || !ctx.api.collab?.permissions) return;
    const request = ++sequence, path = ctx.path;
    let permission;
    try { permission = await ctx.api.collab.permissions(path); }
    catch { permission = { writable: false, reason: 'Cannot verify shared-vault permissions' }; }
    if (request !== sequence || path !== ctx.path) return;
    const reset = policyHash !== undefined && policyHash !== permission.policyHash;
    policyHash = permission.policyHash;
    set(permission);
    // Marks made under an earlier policy must not later be saved over the protected baseline.
    if (reset && ctx.doc) {
      try {
        const file = await ctx.api.pdfFile.read(path);
        if (request === sequence && path === ctx.path) await ctx.reader.reload(file.bytes, { mtimeMs: file.mtimeMs, size: file.size });
      } catch (error) { ctx.setStatus(`Could not refresh the PDF after its permissions changed: ${error.message}`); }
    }
    return permission;
  };
  ctx.api.collab?.onChanged(() => refresh());
  ctx.api.collab?.onReset?.(() => { set({ writable: false, reason: 'Permissions changed — refreshing the PDF' }); refresh(); });
  const observer = new MutationObserver(() => {
    for (const input of ctx.scroll.querySelectorAll('.annotationLayer input, .annotationLayer textarea, .annotationLayer select')) input.disabled = !ctx.writable;
  });
  observer.observe(ctx.scroll, { childList: true, subtree: true });
  ctx.scroll.addEventListener('beforeinput', event => { if (!ctx.writable) { event.preventDefault(); event.stopPropagation(); } }, true);
  return { refresh, set };
}
