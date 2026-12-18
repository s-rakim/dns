import json
import tempfile
import unittest
from pathlib import Path

from tests import helpers
from mydns.catalog import Catalog
from mydns.store import Store, normalize_custom_list, normalize_profile
from mydns.sync import label_key


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "state.json"
        self.catalog = Catalog(helpers.CATALOG)

    def tearDown(self):
        self.tmp.cleanup()

    def test_first_start_creates_a_default_profile(self):
        store = Store(self.path, self.catalog, "UTC")
        state = store.get()
        self.assertEqual(len(state["profiles"]), 1)
        pid = state["settings"]["default_profile"]
        self.assertIn(pid, state["profiles"])
        self.assertTrue(self.path.exists())

    def test_custom_lists_survive_later_saves(self):
        store = Store(self.path, self.catalog, "UTC")
        store.update(lambda st: st["custom_lists"].append(normalize_custom_list({"url": "https://example.com/list.txt"}, set())))
        store.update(lambda st: None)
        lists = Store(self.path, self.catalog, "UTC").get()["custom_lists"]
        self.assertEqual([c["urls"] for c in lists], [["https://example.com/list.txt"]])

    def test_updates_bump_the_revision_and_persist(self):
        store = Store(self.path, self.catalog, "UTC")
        pid = store.get()["settings"]["default_profile"]

        def add(state):
            state["profiles"][pid]["denylist"] = [{"id": "Ads.Example.com"}, {"id": "ads.example.com"}, "bad thing"]
        store.update(add)
        state = store.get()
        self.assertEqual(state["revision"], 1)
        self.assertEqual(state["profiles"][pid]["denylist"], [{"id": "ads.example.com", "active": True}])
        again = Store(self.path, self.catalog, "UTC").get()
        self.assertEqual(again["profiles"][pid]["denylist"], state["profiles"][pid]["denylist"])

    def test_broken_state_file_is_kept_aside(self):
        self.path.write_text("{not json")
        store = Store(self.path, self.catalog, "UTC")
        self.assertEqual(len(store.get()["profiles"]), 1)
        self.assertTrue(list(self.path.parent.glob("state.broken-*.json")))

    def test_rewrites_get_a_record_type(self):
        profile = normalize_profile({"id": "abcdef", "name": "Test", "rewrites": [
            {"name": "nas.home", "content": "100.64.0.20"},
            {"name": "v6.home", "content": "fd7a:115c:a1e0::20"},
            {"name": "alias.home", "content": "nas.home"},
            {"name": "broken.home", "content": "not valid!"},
        ]}, self.catalog, "UTC")
        kinds = {r["name"]: r["type"] for r in profile["rewrites"]}
        self.assertEqual(kinds, {"nas.home": "A", "v6.home": "AAAA", "alias.home": "CNAME"})

    def test_assign_keeps_only_real_tags(self):
        profile = normalize_profile({"id": "abcdef", "name": "Kids",
                                     "assign": {"tags": ["tag:kids", "kids", "tag:bad tag"], "users": ["a@b.c", ""]}},
                                    self.catalog, "UTC")
        self.assertEqual(profile["assign"]["tags"], ["tag:kids"])
        self.assertEqual(profile["assign"]["users"], ["a@b.c"])


class LabelKey(unittest.TestCase):
    def test_client_part_is_ignored(self):
        a = "||example.org^$important,client=100.64.0.2"
        b = "||example.org^$important,client=100.64.0.2|100.64.0.3"
        self.assertEqual(label_key(a), label_key(b))
        self.assertEqual(label_key("||x.example^$client=~100.64.0.1"), "||x.example^")


class CatalogSanity(unittest.TestCase):
    def test_catalog_loads_and_ids_are_unique(self):
        doc = json.loads((helpers.CATALOG / "lists.json").read_text())
        ids = [item["id"] for item in doc["lists"]]
        self.assertEqual(len(ids), len(set(ids)))
        catalog = Catalog(helpers.CATALOG)
        for lid in doc["default_profile"]["privacy_blocklists"]:
            self.assertIsNotNone(catalog.list(lid), lid)


if __name__ == "__main__":
    unittest.main()
