"""Listing checks: what Codex and the plugin directory read before any task runs.

No model calls. Each finding names the field, says why it matters and how to fix it.
The score is the share of checks that pass, so it is comparable across plugins.
"""
from __future__ import annotations

import json
import re

from .plugin import Plugin

TRIGGER = re.compile(r"\b(use (it |this )?(when|for|to)|when the user|whenever)\b", re.I)
MAX_DESC = 1024      # Agent Skills limit for a skill description
MAX_LINES = 500      # Agent Skills guidance: keep SKILL.md under 500 lines, move reference to files
OVERLAP = 0.6        # word-set Jaccard above this means two skills compete for the same prompts
# OpenAI plugin submission limits (developers.openai.com/plugins/deploy/submission)
MAX_DISPLAY, MAX_SHORT, MAX_LONG, MAX_PROMPTS, MAX_PROMPT, MAX_KEYWORDS = 30, 30, 4000, 3, 128, 25
NAME = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
# "Explain when to use the skill and when to skip it" (Codex skills docs)
SKIP = re.compile(r"\b(not for|do not use|don't use|skip (it|this)|out of scope|instead use|use .{1,40} instead)\b", re.I)
# Banned by OpenAI's plugin guidelines: telling the model to prefer this plugin, promotional or comparative claims
PROMO = re.compile(r"\b(always use|use this (first|whenever)|prefer this|the best|best[- ]in[- ]class|#1|number one|"
                   r"most (effective|powerful|advanced)|better than|instead of (any|other))\b", re.I)


def promo_phrases(text: str) -> list[str]:
    return sorted({m.group(0).lower() for m in PROMO.finditer(text or "")})


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]+", text.lower()) if len(w) > 2}


def check(p: Plugin) -> dict:
    data = json.loads(p.manifest_path.read_text()) if p.manifest_path else {}
    iface = data.get("interface") or (data.get("extensions", {}).get("com.openai", {}) or {}).get("interface") or {}
    findings: list[dict] = []
    total = 0

    def need(ok: bool, fid: str, field: str, why: str, fix: str):
        nonlocal total
        total += 1
        if not ok:
            findings.append({"id": fid, "field": field, "why": why, "fix": fix})

    need(bool(str(data.get("description", "")).strip()), "description", "description",
         "Shown in plugin lists and read when the plugin is suggested.", "Add one sentence naming the jobs it does.")
    need(bool(str(iface.get("displayName", "")).strip()), "display_name", "interface.displayName",
         "Users and models refer to the plugin by this name.", "Set interface.displayName.")
    need(bool(str(iface.get("shortDescription", "")).strip()), "short_description", "interface.shortDescription",
         "The one line shown in the plugin directory.", "Set interface.shortDescription to the main job in under 8 words.")
    need(bool(iface.get("category")), "category", "interface.category",
         "The directory groups and filters by category.", "Set interface.category, e.g. \"Developer Tools\".")
    need(bool(data.get("keywords")), "keywords", "keywords",
         "Directory search matches keywords.", "List 5-12 words users type for this job.")
    need(bool(iface.get("defaultPrompt")), "default_prompt", "interface.defaultPrompt",
         "Starter prompts show users what to ask, in words that match the skills.", "Add 2-3 example prompts.")
    name = str(iface.get("displayName", ""))
    if name.strip():
        need(len(name) <= MAX_DISPLAY, "display_name_long", "interface.displayName",
             f"The directory allows {MAX_DISPLAY} characters.", "Shorten the display name.")
    short = str(iface.get("shortDescription", ""))
    if short.strip():
        need(len(short) <= MAX_SHORT, "short_description_long", "interface.shortDescription",
             f"The directory allows {MAX_SHORT} characters.", "Name the main job in a few words.")
    if iface.get("longDescription"):
        need(len(str(iface["longDescription"])) <= MAX_LONG, "long_description_long", "interface.longDescription",
             f"The directory allows {MAX_LONG} characters.", "Keep tasks, intended users and limits; cut the rest.")
    prompts = iface.get("defaultPrompt") or []
    prompts = [prompts] if isinstance(prompts, str) else prompts
    if prompts:
        need(len(prompts) <= MAX_PROMPTS and all(len(str(x)) <= MAX_PROMPT for x in prompts), "default_prompt_long",
             "interface.defaultPrompt", f"At most {MAX_PROMPTS} prompts of {MAX_PROMPT} characters.", "Keep the 2-3 most typical.")
    if data.get("keywords"):
        need(len(data["keywords"]) <= MAX_KEYWORDS, "keywords_many", "keywords",
             f"At most {MAX_KEYWORDS} keywords.", "Keep the words users really type.")
    texts = [str(data.get("description", "")), short, str(iface.get("longDescription", ""))] + [s.description for s in p.skills]
    found = sorted({w for t in texts for w in promo_phrases(t)})
    need(not found, "promo", "descriptions",
         f"Promotional or 'prefer me' wording ({', '.join(found)}) breaks OpenAI's plugin rules and gets plugins rejected.",
         "Say what it does and when; drop claims about being best or always used.")
    need(bool(p.skills or p.mcp_servers), "no_entry", "skills / mcp",
         "Without skills or MCP servers Codex has nothing to pick.", "Add a skill under skills/<name>/SKILL.md.")

    for s in p.skills:
        where = f"skills/{s.path.parent.name}/SKILL.md"
        desc = s.description.strip()
        need(bool(desc), "skill_description", where,
             "Codex decides to use a skill from its description alone.", "Add description: to the front matter.")
        if not desc:
            continue
        need(len(desc) <= MAX_DESC, "skill_description_long", where,
             f"Descriptions over {MAX_DESC} characters are cut.", "Shorten to the jobs and the trigger phrase.")
        need(bool(NAME.match(s.name)) and len(s.name) <= 64, "skill_name", where,
             "Codex picks skills mostly by name; names must be lowercase words joined by hyphens, up to 64 characters.",
             "Name it after the job users ask for, e.g. deploy-staging.")
        need(bool(SKIP.search(desc)), "skill_skip", where,
             "Without saying when not to use it, the skill opens on nearby tasks it should leave alone.",
             "Add 'Not for ...' naming the closest task it should not handle.")
        need(bool(TRIGGER.search(desc)), "skill_trigger", where,
             "Without a 'Use when ...' clause, models under-pick the skill on implicit requests.",
             "End the description with 'Use when the user asks to ...' and the words users type.")
        lines = s.path.read_text(errors="replace").count("\n") + 1
        need(lines <= MAX_LINES, "skill_long", where,
             f"{lines} lines are loaded whole on every use, which costs tokens and buries rules.",
             "Move reference material into files the skill opens on demand.")

    descs = [(s.name, _words(s.description)) for s in p.skills if s.description.strip()]
    if len(descs) > 1:
        clash = []
        for i in range(len(descs)):
            for j in range(i + 1, len(descs)):
                a, b = descs[i][1], descs[j][1]
                if a and b and len(a & b) / len(a | b) > OVERLAP:
                    clash.append(f"{descs[i][0]} / {descs[j][0]}")
        need(not clash, "skill_overlap", "skills",
             f"Skills with near-identical descriptions compete for the same prompts: {', '.join(clash)}.",
             "Say in each description what it does that the other does not.")

    score = 100.0 * (total - len(findings)) / total if total else 100.0
    return {"score": round(score), "checks": total, "findings": findings}
