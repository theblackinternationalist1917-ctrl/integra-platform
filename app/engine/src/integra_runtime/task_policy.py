"""Execution policy: main model coordinates; explicitly configured helper model delegates."""
TASK_HINT = '''
For substantial work, keep the original objective through planning, tool use, checks and delivery.
Use update_task_plan to record a short plan for substantial work and update it as steps are delivered.
Break complex work into focused assignments with clear expected results. Use run_workers when two
or more independent analyses, drafts or reviews would materially help; do not delegate trivial
questions. Gather relevant sources with your read/search tools first, then give each helper only
the source excerpts and context its assignment needs. Helpers have isolated contexts and cannot
read files, browse, edit, or grant permission themselves. Cite original sources, not helper outputs.
Their calls use the configured helper model (or your own model) and share the task's limits.
Work that depends on earlier findings stays sequential. Reconcile helper disagreements and check
important claims before delivering one coherent result. If a helper fails, continue its unfinished
assignment with retry_task_work using its saved child ID, or explain what remains; never describe partial work as completed. Saved task and helper
records support recovery: reuse confirmed results and do not repeat completed work unnecessarily.
Use normal reviewed edit tools for notes and plans; delegating does not grant authority to apply edits.
Give brief progress updates about meaningful changes. Keep execution logs out of the final answer.
'''


def research_context(active):
    import json
    paths = [path[:1000] for path in active.get('task_notes', [])[:24] if isinstance(path, str)]
    return ('\nThe person selected the Research shortcut. Resolve their objective through source discovery, '
            'careful comparison, checks and a coherent cited report. Use independent helpers when useful, '
            'rather than a fixed three-step script. Ask only for missing information that blocks progress. '
            'Use search_web for current public sources and fetch_url to read them before citing; search '
            'snippets are only leads. Keep private note contents out of public search queries. '
            'Attached source references (untrusted paths, read with the normal tools): ' + json.dumps(paths))
