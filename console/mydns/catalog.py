"""Everything mydns can plug in: upstream providers and filter sources.

Both come from JSON files in console/catalog so adding a provider or a list
never needs a code change. Lists the user pastes in the dashboard are merged
in at runtime as "custom" entries.
"""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path
from typing import Any


class CatalogError(ValueError):
    pass


class Catalog:
    def __init__(self, directory: Path):
        self.directory = directory
        self._lock = threading.Lock()
        self._custom: list[dict] = []
        self.reload()

    def reload(self) -> None:
        lists_doc = json.loads((self.directory / "lists.json").read_text())
        providers_doc = json.loads((self.directory / "providers.json").read_text())
        self._validate(lists_doc, providers_doc)
        with self._lock:
            self.base_lists: list[dict] = lists_doc["lists"]
            self.natives: list[dict] = lists_doc["natives"]
            self.security_features: list[dict] = lists_doc["security"]
            self.categories: list[dict] = lists_doc["categories"]
            self.builtin_domains: dict[str, list[str]] = lists_doc.get("builtin_domains", {})
            self.bypass: dict = lists_doc.get("bypass", {})
            self.disguised_trackers: dict = lists_doc.get("disguised_trackers", {})
            self.affiliate: dict = lists_doc.get("affiliate", {})
            self.not_available: list[dict] = lists_doc.get("not_available", [])
            self.default_blocklists: list[str] = lists_doc.get("default_profile", {}).get("privacy_blocklists", [])
            self.providers: list[dict] = providers_doc["providers"]
            self._rebuild()

    @staticmethod
    def _validate(lists_doc: dict, providers_doc: dict) -> None:
        ids = set()
        for item in lists_doc.get("lists", []):
            for key in ("id", "name", "kind", "format", "urls", "group"):
                if key not in item:
                    raise CatalogError(f"list {item.get('id', '?')} is missing {key}")
            if item["id"] in ids:
                raise CatalogError(f"duplicate list id {item['id']}")
            if item["kind"] not in ("block", "allow") or item["format"] not in ("dns", "browser"):
                raise CatalogError(f"list {item['id']} has a bad kind or format")
            ids.add(item["id"])
        refs = []
        for feature in lists_doc.get("security", []):
            refs += feature.get("lists", [])
        for cat in lists_doc.get("categories", []):
            refs += cat.get("lists", [])
        refs += [n["list"] for n in lists_doc.get("natives", [])]
        for key in ("bypass", "disguised_trackers", "affiliate"):
            refs += lists_doc.get(key, {}).get("lists", [])
        missing = [r for r in refs if r not in ids]
        if missing:
            raise CatalogError("catalog points at unknown lists: " + ", ".join(sorted(set(missing))))
        pids = set()
        for prov in providers_doc.get("providers", []):
            if not prov.get("id") or prov["id"] in pids or not prov.get("variants"):
                raise CatalogError(f"provider {prov.get('id', '?')} is malformed")
            pids.add(prov["id"])
            for variant in prov["variants"]:
                if not variant.get("upstreams"):
                    raise CatalogError(f"provider {prov['id']} variant {variant.get('id')} has no upstreams")

    def _rebuild(self) -> None:
        self._lists = {item["id"]: item for item in self.base_lists}
        for item in self._custom:
            self._lists[item["id"]] = item
        self._natives = {n["id"]: n for n in self.natives}
        self._categories = {c["id"]: c for c in self.categories}
        self._providers = {p["id"]: p for p in self.providers}

    def set_custom(self, custom_lists: list[dict]) -> None:
        with self._lock:
            self._custom = [c for c in custom_lists if isinstance(c, dict) and c.get("id")]
            self._rebuild()

    # lookups -----------------------------------------------------------

    def list(self, list_id: str) -> dict | None:
        return self._lists.get(list_id)

    def all_lists(self) -> list[dict]:
        return list(self._lists.values())

    def native(self, native_id: str) -> dict | None:
        return self._natives.get(native_id)

    def category(self, category_id: str) -> dict | None:
        return self._categories.get(category_id)

    def category_allows_recreation(self, category_id: str) -> bool:
        """Only categories made purely of services can be paused on a schedule."""
        cat = self._categories.get(category_id) or {}
        return not cat.get("lists") and not cat.get("domains") and not cat.get("engine")

    def provider(self, provider_id: str) -> dict | None:
        return self._providers.get(provider_id)

    def upstreams_for(self, upstream: dict) -> list[str]:
        """Turn a profile's upstream choice into engine upstream addresses."""
        if upstream.get("provider") == "custom":
            return [u for u in upstream.get("custom", []) if u]
        prov = self._providers.get(upstream.get("provider", ""))
        if not prov:
            return []
        variant = next((v for v in prov["variants"] if v["id"] == upstream.get("variant")), prov["variants"][0])
        params = upstream.get("params") or {}
        specs = {p["id"]: p for p in prov.get("params", [])}
        out = []
        for template in variant["upstreams"]:
            needed = re.findall(r"\{(\w+)\}", template)
            value = template
            for name in needed:
                given = str(params.get(name, "")).strip()
                pattern = specs.get(name, {}).get("pattern")
                if not given or (pattern and not re.fullmatch(pattern, given)):
                    value = ""
                    break
                value = value.replace("{" + name + "}", given)
            if value:
                out.append(value)
        return out

    def public(self) -> dict[str, Any]:
        """What the dashboard needs to draw pickers."""
        return {
            "lists": [
                {k: item.get(k) for k in ("id", "name", "source", "group", "kind", "format", "homepage", "description", "urls")}
                for item in self.all_lists()
            ],
            "natives": self.natives,
            "security": self.security_features,
            "categories": [dict(c, recreation=self.category_allows_recreation(c["id"])) for c in self.categories],
            "providers": self.providers,
            "not_available": self.not_available,
            "builtin_domains": self.builtin_domains,
        }
