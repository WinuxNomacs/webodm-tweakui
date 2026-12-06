"""
Tests of the TweakUI plugin: it registers, its scripts and stylesheet are on WebODM's pages, and each user's
settings (the data store, the API, settings.js and the settings page), the themes (theme.css), Source Frames,
Storage and Performance.
"""
import errno
import inspect
import io
import json
import math
import os
import re
import shutil
import signal
import tempfile
import time
import zipfile
from unittest import mock

import numpy as np
from django.contrib.auth.models import User
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils.html import escape
from rest_framework import status

from app.plugins import Menu, disable_plugin, enable_plugin, get_plugin_by_name
from app.models import Project, Task
from app.plugins.data_store import UserDataStore
from app.tests.classes import BootTestCase
from coreplugins.tweakui import export, features, frames, tile_cache

API = "/api/plugins/tweakui/settings"


def plugin_scripts():
    """The scripts the plugin puts on every page, in order"""
    return get_plugin_by_name("tweakui").include_js_files()


def page_url(name, css=False):
    """The URL WebODM puts on its pages for one of the plugin's scripts or stylesheets (4.1.0 adds ?v=<version>)"""
    plugin = get_plugin_by_name("tweakui")
    base = "/plugins/tweakui/" + name
    return next(u for u in (plugin.get_include_css_urls() if css else plugin.get_include_js_urls())
                if u == base or u.startswith(base + "?"))


def defaults(**changes):
    """Every setting at its default, but for the given changes"""
    return dict({"units_in_header": False, "hide_nav_pane": False, "auto_hide_nav_pane": False, "auto_hide_delay": 500, "resize_nav_pane": False, "show_configured_option_count": False, "expand_configured_options": False, "replace_preset_menu": False, "enhanced_task_details": False,
                 "task_details_times": True, "task_details_preset": True, "task_details_options": True, "task_details_command": True,
                 "task_details_step": True, "expand_task_controls": False, "surprise_me": False, "surprise_me_interaction": True, "movable_controls": False, "other_tasks": False,
                 "source_frames_2d": False, "source_frames_3d": False, "zoom_override_2d": False, "zoom_sensitivity_2d": 100, "map_search": False, "tile_cache": False, "fewer_tile_requests": False,
                 "load_ahead_on": False, "load_ahead": 25, "keep_more_tiles_on": False, "keep_more_tiles": 50, "fade_in_speed_on": False, "fade_in_speed": 0,
                 "ortho_export": False, "zoom_override_3d": False, "zoom_sensitivity_3d": 100, "storage_view": False, "performance_view": False, "performance_refresh": 3, "performance_history": 5, "show_theme_menu": True, "theme": "webodm"},
                **changes)


def PRESET_COLORS():
    from coreplugins.tweakui.themes import PRESETS
    return dict(PRESETS["nord"]["colors"])


class TweakUITestCase(BootTestCase):
    def setUp(self):
        super().setUp()
        disable_plugin("tweakui")
        enable_plugin("tweakui")
        self.client = self.login("testuser")

    def tearDown(self):
        disable_plugin("tweakui")

    def login(self, username):
        client = Client()
        client.login(username=username, password="test1234")
        return client

    def patch(self, data, client=None):
        return (client or self.client).patch(API, json.dumps(data), content_type="application/json")

    def script_settings(self, client):
        res = client.get("/plugins/tweakui/settings.js")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        body = res.content.decode()
        return self.script_value(body, "settings")

    def script_value(self, body, name):
        """The JSON value settings.js gives window.TweakUI.<name>, or None"""
        for line in body.splitlines():
            if line.startswith("window.TweakUI.%s = " % name):
                return json.loads(line.split(" = ", 1)[1].rstrip(";"))
        return None


class TestThePlugin(TweakUITestCase):
    def test_the_plugin_is_found_and_enabled(self):
        plugin = get_plugin_by_name("tweakui")
        self.assertIsNotNone(plugin)
        self.assertEqual(plugin.get_manifest()["name"], "TweakUI")

    def test_the_dashboard_includes_the_scripts_settings_and_the_helpers_first_and_the_stylesheet(self):
        res = self.client.get("/dashboard/")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        for name in ("settings.js", "core.js", "main.js", "task_options.js", "theme_menu.js", "units_menu.js",
                     "movable_controls.js", "vendor/split/split.js", "other_tasks.js", "pick3d.js", "source_frames.js",
                     "zoom_override.js", "map_search.js", "surprise_me.js"):
            self.assertContains(res, "<script src='%s'></script>" % page_url(name), html=True)
        html = res.content.decode()
        # The settings, then the helpers (core.js), before every other script
        self.assertLess(html.index("/plugins/tweakui/settings.js"), html.index("/plugins/tweakui/core.js"))
        for name in plugin_scripts()[2:]:
            self.assertLess(html.index("/plugins/tweakui/core.js"), html.index("/plugins/tweakui/" + name), name)
        # The divider before Ortho Overlays, which uses it
        self.assertLess(html.index("/plugins/tweakui/vendor/split/split.js"), html.index("/plugins/tweakui/other_tasks.js"))
        # The 3D pick before the scripts that use it
        for name in ("source_frames.js", "zoom_override.js"):
            self.assertLess(html.index("/plugins/tweakui/pick3d.js"), html.index("/plugins/tweakui/" + name))
        for name in ("main.css", "theme.css", "vendor/split/split.css"):
            self.assertContains(res, "<link href='%s' rel='stylesheet' type='text/css'>" % page_url(name, css=True),
                                html=True)

    def test_the_scripts_and_stylesheet_are_served(self):
        for name in ("settings.js", "core.js", "main.js", "task_options.js", "theme_menu.js", "units_menu.js",
                     "movable_controls.js", "other_tasks.js", "pick3d.js", "source_frames.js", "zoom_override.js",
                     "map_search.js", "surprise_me.js", "settings_page.js", "vendor/fireworks-js/fireworks.umd.js",
                     "vendor/split/split.js", "main.css", "theme.css", "vendor/split/split.css"):
            res = self.client.get("/plugins/tweakui/" + name)
            self.assertEqual(res.status_code, status.HTTP_200_OK, name)

    def test_the_public_files_are_kept_by_the_browser_and_asked_again_on_each_page(self):
        # WebODM 4.1.1 answers "no-store" for whatever has no Cache-Control, its plugins' public files included
        for client in (self.client, Client()):
            for name in ("main.js", "main.css", "vendor/split/split.js", "previews/admin.webp"):
                res = client.get("/plugins/tweakui/" + name)
                self.assertEqual(res.status_code, status.HTTP_200_OK, name)
                self.assertEqual(res["Cache-Control"], "no-cache", name)
                again = client.get("/plugins/tweakui/" + name, HTTP_IF_MODIFIED_SINCE=res["Last-Modified"])
                self.assertEqual(again.status_code, status.HTTP_304_NOT_MODIFIED, name)
                self.assertEqual(again["Cache-Control"], "no-cache", name)
        # The views keep their own
        self.assertEqual(self.client.get("/plugins/tweakui/settings.js")["Cache-Control"], "no-store")
        self.assertEqual(self.client.get("/plugins/tweakui/theme.css")["Cache-Control"], "no-store")

    def test_only_files_inside_the_public_folder_are_served(self):
        for path in ("missing.js", "..%2fplugin.py", "%2e%2e/plugin.py", "vendor/..%2f..%2fplugin.py", "%2fetc%2fpasswd"):
            res = self.client.get("/plugins/tweakui/" + path)
            # Django's static serve refuses a path out of the folder (400) as it does a missing file (404)
            self.assertIn(res.status_code, (status.HTTP_400_BAD_REQUEST, status.HTTP_404_NOT_FOUND), path)
            self.assertNotIn(b"class Plugin", b"".join(res) if res.streaming else res.content, path)

    def test_the_side_menu_has_a_tweakui_item_linking_to_the_settings_page(self):
        res = self.client.get("/dashboard/")
        self.assertContains(res, 'href="/plugins/tweakui/"')
        self.assertContains(res, "fa-sliders-h")

    def test_a_disabled_plugin_is_left_out_of_the_pages(self):
        disable_plugin("tweakui")
        res = self.client.get("/dashboard/")
        self.assertNotContains(res, "/plugins/tweakui/")


class TestSettings(TweakUITestCase):
    def test_a_new_user_gets_the_defaults_with_show_configured_option_count_off(self):
        res = self.client.get(API)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.json(), defaults())

    def test_a_change_is_saved_in_the_user_s_own_data_store(self):
        res = self.patch({"show_configured_option_count": True})
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.json(), defaults(show_configured_option_count=True))
        store = UserDataStore("tweakui", User.objects.get(username="testuser"))
        self.assertEqual(store.get_json("settings"), defaults(show_configured_option_count=True))
        self.assertEqual(self.client.get(API).json(), defaults(show_configured_option_count=True))

    def test_a_save_locks_the_user_s_row_before_it_reads_and_writes_so_saves_at_once_take_turns(self):
        # Two settings ticked quickly each read the settings, change one and write them all back: without the lock
        # the later write put back the other's setting as it was (seen live: most of six saves at once were lost)
        for request in (lambda: self.patch({"map_search": True}),
                        lambda: self.client.post("/api/plugins/tweakui/themes", json.dumps(
                            {"name": "Locked", "colors": PRESET_COLORS()}), content_type="application/json")):
            with CaptureQueriesContext(connection) as queries:
                self.assertLess(request().status_code, 300)
            sql = [q["sql"] for q in queries.captured_queries]
            lock = next(i for i, q in enumerate(sql) if "FOR UPDATE" in q and "auth_user" in q)
            read = next(i for i, q in enumerate(sql) if "app_plugindatum" in q)
            self.assertLess(lock, read)

    def test_each_user_has_their_own_settings(self):
        self.patch({"show_configured_option_count": True})
        other = self.login("testuser2")
        self.assertEqual(other.get(API).json(), defaults())
        self.assertEqual(self.script_settings(other), defaults())

    def test_unknown_settings_and_wrong_types_are_refused_and_nothing_is_saved(self):
        for data in ({"nope": True}, {"show_configured_option_count": "yes"}, {"show_configured_option_count": 1}, [True],
                     {"theme": "nope"}, {"theme": 1}):
            res = self.patch(data)
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, data)
            self.assertIn("detail", res.json())
        self.assertEqual(self.client.get(API).json(), defaults())

    def test_saved_settings_no_longer_known_or_of_the_wrong_type_fall_back_to_the_defaults(self):
        UserDataStore("tweakui", User.objects.get(username="testuser")).set_json(
            "settings", {"show_configured_option_count": "x", "removed": 1, "theme": "removed-theme"})
        self.assertEqual(self.client.get(API).json(), defaults())

    def test_logged_out_users_get_neither_the_api_nor_the_page(self):
        anonymous = Client()
        self.assertIn(anonymous.get(API).status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.assertIn(self.patch({"show_configured_option_count": True}, client=anonymous).status_code,
                      (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        self.assertEqual(anonymous.get("/plugins/tweakui/").status_code, status.HTTP_302_FOUND)

    def test_settings_js_gives_the_user_s_settings_uncached_and_the_defaults_when_logged_out(self):
        self.patch({"show_configured_option_count": True})
        res = self.client.get("/plugins/tweakui/settings.js")
        self.assertTrue(res["Content-Type"].startswith("application/javascript"))
        self.assertEqual(res["Cache-Control"], "no-store")
        self.assertEqual(self.script_settings(self.client), defaults(show_configured_option_count=True))
        self.assertEqual(self.script_settings(Client()), defaults())

    def test_settings_js_says_desktop_only_in_webodm_s_desktop_mode(self):
        self.assertIsNone(self.script_value(self.client.get("/plugins/tweakui/settings.js").content.decode(), "desktop"))
        with self.settings(DESKTOP_MODE=True):
            script = self.client.get("/plugins/tweakui/settings.js").content.decode()
        self.assertIs(self.script_value(script, "desktop"), True)

    def test_settings_js_says_windows_only_when_webodm_runs_on_windows(self):
        self.assertIsNone(self.script_value(self.client.get("/plugins/tweakui/settings.js").content.decode(), "windows"))
        with mock.patch("coreplugins.tweakui.api.WINDOWS", True):
            script = self.client.get("/plugins/tweakui/settings.js").content.decode()
        self.assertIs(self.script_value(script, "windows"), True)

    def test_a_patch_without_the_csrf_token_is_refused(self):
        client = Client(enforce_csrf_checks=True)
        client.login(username="testuser", password="test1234")
        self.assertEqual(self.patch({"show_configured_option_count": True}, client=client).status_code,
                         status.HTTP_403_FORBIDDEN)


class TestSettingsPage(TweakUITestCase):
    def test_the_page_opens_with_the_general_category_and_the_task_options_setting(self):
        res = self.client.get("/plugins/tweakui/")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertContains(res, 'href="#general"')
        self.assertContains(res, 'data-section="general"')
        self.assertContains(res, "Task Options")
        self.assertContains(res, 'data-setting="show_configured_option_count"')
        self.assertContains(res, 'data-api="/api/plugins/tweakui/"')
        self.assertContains(res, "csrfmiddlewaretoken")
        self.assertNotContains(res, "{#")
        self.assertNotContains(res, "comment %}")

    def test_enhanced_task_details_and_its_parts_are_under_task_details_with_their_names(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        options, details = page.index(">Task Options</h5>"), page.index(">Task Details</h5>")
        self.assertLess(options, page.index('data-setting="show_configured_option_count"'))
        self.assertLess(page.index('data-setting="show_configured_option_count"'), details)
        self.assertLess(details, page.index('data-setting="enhanced_task_details"'))
        for name in ("Start and End Times", "Matching Preset", "Option Bubbles",
                     "ODX Command", "Current Processing Stage"):
            self.assertGreater(page.index(name), details)

    def test_expand_configured_is_under_task_options_off_by_default_and_shows_the_saved_value(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        options, details = page.index(">Task Options</h5>"), page.index(">Task Details</h5>")
        self.assertLess(options, page.index('data-setting="expand_configured_options"'))
        self.assertLess(page.index('data-setting="expand_configured_options"'), details)
        self.assertIn("Configured Options When Collapsed", page)
        self.assertNotIn('data-setting="expand_configured_options" checked', page)
        self.patch({"expand_configured_options": True})
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="expand_configured_options" checked')

    def test_expand_task_controls_is_under_task_details_off_by_default_and_shows_the_saved_value(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        details = page.index(">Task Details</h5>")
        self.assertLess(details, page.index('data-setting="expand_task_controls"'))
        self.assertLess(page.index('data-setting="expand_task_controls"'), page.index('id="tweakui-themes"'))
        self.assertIn("Task Buttons When Minimized", page)
        self.assertNotIn('data-setting="expand_task_controls" checked', page)
        self.patch({"expand_task_controls": True})
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="expand_task_controls" checked')

    def test_the_checkbox_shows_the_saved_value(self):
        self.assertNotContains(self.client.get("/plugins/tweakui/"), 'data-setting="show_configured_option_count" checked')
        self.patch({"show_configured_option_count": True})
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="show_configured_option_count" checked')

    def test_enhanced_task_details_is_off_by_default_and_its_checkbox_shows_the_saved_value(self):
        page = self.client.get("/plugins/tweakui/")
        self.assertContains(page, 'data-setting="enhanced_task_details"')
        self.assertNotContains(page, 'data-setting="enhanced_task_details" checked')
        self.assertEqual(self.patch({"enhanced_task_details": True}).json(), defaults(enhanced_task_details=True))
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="enhanced_task_details" checked')

    def test_each_part_of_enhanced_task_details_is_on_by_default_under_it_and_can_be_turned_off(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        box = page[page.index('data-depends="enhanced_task_details"'):]
        for part in ("times", "preset", "options", "command", "step"):
            self.assertIn('data-setting="task_details_%s" checked' % part, box[:box.index("</section>")])
        self.assertEqual(self.patch({"task_details_command": False}).json(), defaults(task_details_command=False))
        self.assertNotContains(self.client.get("/plugins/tweakui/"), 'data-setting="task_details_command" checked')
        self.assertEqual(self.script_settings(self.client)["task_details_command"], False)

    def test_units_in_header_is_off_by_default_first_under_general_global_controls_and_can_be_turned_on(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        general = page[page.index('<section id="tweakui-general"'):]
        general = general[:general.index("</section>")]
        self.assertLess(general.index("Global Controls"), general.index("Task Options"))
        self.assertIn('data-setting="units_in_header">', general)
        self.assertIn("Units Menu", general)
        self.assertEqual(self.patch({"units_in_header": True}).json(), defaults(units_in_header=True))
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="units_in_header" checked')
        self.assertEqual(self.script_settings(self.client)["units_in_header"], True)

    def test_the_navigation_pane_settings_have_a_group_of_their_own_after_global_controls(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        general = page[page.index('<section id="tweakui-general"'):]
        general = general[:general.index("</section>")]
        group = general.index(">Navigation Pane</h5>")
        self.assertLess(general.index("Global Controls"), group)
        self.assertLess(general.index('data-setting="units_in_header"'), group)
        for name in ("hide_nav_pane", "auto_hide_nav_pane", "resize_nav_pane"):
            self.assertLess(group, general.index('data-setting="%s"' % name))
        self.assertLess(general.index('data-setting="resize_nav_pane"'), general.index("Task Options"))

    def test_a_settings_summary_shows_with_a_more_button_for_the_rest_of_its_description_hidden_until_pressed(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        hide = features.setting("hide_nav_pane")
        self.assertIn(str(escape(hide.summary)), page)
        self.assertIn('aria-controls="tweakui-hide_nav_pane-more">More</a>', page)
        self.assertIn('id="tweakui-hide_nav_pane-more" hidden>', page)
        # A setting whose summary says it all has no More
        self.assertIsNone(features.setting("task_details_times").more)
        self.assertNotIn("tweakui-task_details_times-more", page)

    def test_hide_navigation_pane_is_off_by_default_under_general_global_controls_and_can_be_turned_on(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        general = page[page.index('<section id="tweakui-general"'):]
        general = general[:general.index("</section>")]
        self.assertLess(general.index('data-setting="units_in_header"'), general.index('data-setting="hide_nav_pane">'))
        self.assertLess(general.index('data-setting="hide_nav_pane"'), general.index("Task Options"))
        self.assertIn("Collapsible Navigation Pane", general)
        self.assertEqual(self.patch({"hide_nav_pane": True}).json(), defaults(hide_nav_pane=True))
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="hide_nav_pane" checked')
        self.assertEqual(self.script_settings(self.client)["hide_nav_pane"], True)
        self.assertIn("nav_pane.js", plugin_scripts())

    def test_auto_hide_navigation_pane_is_an_off_part_of_hide_navigation_pane_with_its_hide_delay_within_it(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        general = page[page.index('<section id="tweakui-general"'):]
        general = general[:general.index("</section>")]
        hide_box = general.index('data-depends="hide_nav_pane"')
        auto = general.index('data-setting="auto_hide_nav_pane">')
        delay_box = general.index('data-depends="auto_hide_nav_pane"')
        self.assertLess(hide_box, auto)
        self.assertLess(auto, delay_box)
        self.assertLess(delay_box, general.index('data-setting="auto_hide_delay"'))
        self.assertLess(general.index('data-setting="auto_hide_delay"'), general.index('data-setting="resize_nav_pane"'))
        self.assertIn("Auto-hide", general)
        self.assertIn("Hide Delay", general)
        self.assertIn('Hide Delay <span class="tweakui-default text-muted">(Default: 500 ms)</span>', general)
        self.assertIn('data-slider-of="auto_hide_delay" min="200" max="3000" step="100" value="500"', general)
        self.assertIn('type="number" id="tweakui-auto_hide_delay"', general)
        self.assertEqual(self.patch({"auto_hide_nav_pane": True, "auto_hide_delay": 1250}).json(),
                         defaults(auto_hide_nav_pane=True, auto_hide_delay=1250))
        self.assertIn('data-saved="1250"', self.client.get("/plugins/tweakui/").content.decode())
        self.assertEqual(self.script_settings(self.client)["auto_hide_delay"], 1250)

    def test_zoom_sensitivity_is_a_part_of_each_zoom_override_from_10_to_200_percent(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        for category, which in (("map2d", "2d"), ("map3d", "3d")):
            section = page[page.index('<section id="tweakui-%s"' % category):]
            section = section[:section.index("</section>")]
            override = section.index('data-setting="zoom_override_%s">' % which)
            box = section.index('data-depends="zoom_override_%s"' % which)
            self.assertLess(override, box)
            self.assertLess(box, section.index('data-setting="zoom_sensitivity_%s"' % which))
            self.assertIn('data-slider-of="zoom_sensitivity_%s" min="10" max="200" step="10" value="100"' % which, section)
            self.assertIn('Zoom Sensitivity <span class="tweakui-default text-muted">(Default: 100%)</span>', section)
        self.assertEqual(self.patch({"zoom_override_2d": True, "zoom_sensitivity_2d": 35, "zoom_sensitivity_3d": 200}).json(),
                         defaults(zoom_override_2d=True, zoom_sensitivity_2d=35, zoom_sensitivity_3d=200))
        self.assertEqual(self.script_settings(self.client)["zoom_sensitivity_2d"], 35)
        for value in (9, 201, 50.0):
            self.assertEqual(self.patch({"zoom_sensitivity_3d": value}).status_code, 400)
        self.assertIn("zoom_sensitivity_2d takes 10 to 200", self.patch({"zoom_sensitivity_2d": 300}).json()["detail"])

    def test_the_speed_checkboxes_have_their_numbers_and_estimates_beneath_and_fewer_tile_requests_comes_last(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        section = page[page.index('<section id="tweakui-map2d"'):]
        section = section[:section.index("</section>")]
        self.assertNotIn('data-depends="tile_cache"', section)
        self.assertNotIn("reuse_browser_copies", section)
        names = ("tile_cache", "load_ahead_on", "load_ahead", "keep_more_tiles_on",
                 "keep_more_tiles", "fade_in_speed_on", "fade_in_speed", "fewer_tile_requests")
        order = [section.index('data-setting="%s"' % n) for n in names]
        self.assertEqual(order, sorted(order))
        for name in ("load_ahead", "keep_more_tiles", "fade_in_speed"):
            self.assertIn('<input type="checkbox" data-setting="%s_on">' % name, section)
            self.assertLess(section.index('data-setting="%s_on"' % name), section.index('data-depends="%s_on"' % name))
            self.assertLess(section.index('data-depends="%s_on"' % name), section.index('data-slider-of="%s"' % name))
        # Each slider starts at the first step that changes something, and at the value a first tick gives
        self.assertIn('data-slider-of="load_ahead" min="25" max="200" step="25" value="25"', section)
        self.assertIn('data-slider-of="keep_more_tiles" min="25" max="100" step="25" value="50"', section)
        self.assertIn('data-slider-of="fade_in_speed" data-values="0,50,100,200,300,400" min="0" max="5" step="1" value="0"', section)
        self.assertIn('Distance <span class="tweakui-default text-muted">(Default: 25%)</span>', section)
        self.assertIn('Duration <span class="tweakui-default text-muted">(Default: 0 ms)</span>', section)
        # Distance and Amount each have a line for settings_page.js's memory estimate, after the slider
        for name, kind in (("load_ahead", "load_ahead"), ("keep_more_tiles", "keep_more")):
            self.assertLess(section.index('data-slider-of="%s"' % name),
                            section.index('<p class="text-muted tweakui-estimate" data-estimate="%s" hidden></p>' % kind))
        self.assertEqual(section.count("data-estimate="), 2)
        for name, value in (("load_ahead", 0), ("keep_more_tiles", 0), ("load_ahead", 225), ("keep_more_tiles", 125)):
            self.assertEqual(self.patch({name: value}).status_code, 400, (name, value))
        self.assertEqual(self.patch({"load_ahead_on": True, "fade_in_speed_on": True, "fade_in_speed": 50, "load_ahead": 200}).json(),
                         defaults(load_ahead_on=True, fade_in_speed_on=True, fade_in_speed=50, load_ahead=200))
        page = self.client.get("/plugins/tweakui/").content.decode()
        self.assertIn('<input type="checkbox" data-setting="load_ahead_on" checked>', page)
        self.assertIn('data-slider-of="fade_in_speed" data-values="0,50,100,200,300,400" min="0" max="5" step="1" value="1"', page)
        self.assertIn('data-setting="fade_in_speed" min="0" max="400" step="1" value="50" data-saved="50" data-values="0,50,100,200,300,400"', page)
        for value in (150, 25, 350, 500, 50.0):
            self.assertEqual(self.patch({"fade_in_speed": value}).status_code, 400, value)
        self.assertIn("fade_in_speed takes 0, 50, 100, 200, 300 or 400", self.patch({"fade_in_speed": 150}).json()["detail"])
        self.assertEqual(self.script_settings(self.client)["fade_in_speed"], 50)
        self.assertTrue(self.script_settings(self.client)["fade_in_speed_on"])

    def test_a_number_setting_refuses_a_number_out_of_its_range_or_not_whole(self):
        for value in (199, 3001, 500.0, "500", True):
            res = self.patch({"auto_hide_delay": value})
            self.assertEqual(res.status_code, 400, value)
        self.assertIn("auto_hide_delay takes 200 to 3000", self.patch({"auto_hide_delay": 5000}).json()["detail"])
        self.assertEqual(self.script_settings(self.client)["auto_hide_delay"], 500)

    def test_resize_navigation_pane_is_off_by_default_after_hide_navigation_pane_and_can_be_turned_on(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        general = page[page.index('<section id="tweakui-general"'):]
        general = general[:general.index("</section>")]
        self.assertLess(general.index('data-setting="hide_nav_pane"'), general.index('data-setting="resize_nav_pane">'))
        self.assertLess(general.index('data-setting="resize_nav_pane"'), general.index("Task Options"))
        self.assertIn("Resizable Navigation Pane", general)
        self.assertEqual(self.patch({"resize_nav_pane": True}).json(), defaults(resize_nav_pane=True))
        self.assertEqual(self.script_settings(self.client)["resize_nav_pane"], True)
        self.assertEqual(plugin_scripts().count("nav_pane.js"), 1)

    def test_surprise_me_is_off_by_default_last_under_general_just_for_fun_and_can_be_turned_on(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        general = page[page.index('<section id="tweakui-general"'):]
        general = general[:general.index("</section>")]
        self.assertLess(general.index("Task Details"), general.index("Just for Fun"))
        # Last but its part, Rockets on Right-click (on by default)
        self.assertLess(general.index('data-setting="surprise_me">'), general.index('data-setting="surprise_me_interaction"'))
        self.assertEqual(general.rindex("data-setting="), general.index('data-setting="surprise_me_interaction"'))
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="surprise_me_interaction" checked')
        self.assertIn("Surprise Me", general)
        self.assertEqual(self.patch({"surprise_me": True}).json(), defaults(surprise_me=True))
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="surprise_me" checked')
        self.assertEqual(self.script_settings(self.client)["surprise_me"], True)

    def test_the_theme_menu_is_on_by_default_and_its_checkbox_is_in_the_themes_section(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        themes = page[page.index('<section id="tweakui-themes"'):]
        self.assertIn('data-setting="show_theme_menu" checked', themes[:themes.index("</section>")])
        self.assertEqual(self.patch({"show_theme_menu": False}).json(), defaults(show_theme_menu=False))
        self.assertNotContains(self.client.get("/plugins/tweakui/"), 'data-setting="show_theme_menu" checked')
        self.assertEqual(self.script_settings(self.client)["show_theme_menu"], False)

    def test_the_2d_map_settings_are_off_by_default_in_their_own_section_and_can_be_turned_on(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        self.assertIn('href="#map2d"', page)
        map2d = page[page.index('<section id="tweakui-map2d"'):]
        map2d = map2d[:map2d.index("</section>")]
        for name in ("movable_controls", "other_tasks", "source_frames_2d", "zoom_override_2d", "map_search"):
            self.assertIn('data-setting="%s">' % name, map2d)
            self.assertEqual(self.patch({name: True}).json()[name], True)
            self.assertEqual(self.script_settings(self.client)[name], True)
        self.assertEqual(self.client.get(API).json(),
                         defaults(movable_controls=True, other_tasks=True, source_frames_2d=True, zoom_override_2d=True,
                                  map_search=True))
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="other_tasks" checked')

    def test_the_3d_map_settings_are_off_by_default_in_their_own_section(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        self.assertIn('href="#map3d"', page)
        map3d = page[page.index('<section id="tweakui-map3d"'):]
        map3d = map3d[:map3d.index("</section>")]
        self.assertNotIn("No settings yet.", map3d)
        self.assertIn('data-setting="source_frames_3d">', map3d)
        self.assertIn('data-setting="zoom_override_3d">', map3d)
        self.assertEqual(self.patch({"source_frames_3d": True}).json(), defaults(source_frames_3d=True))
        self.assertEqual(self.patch({"zoom_override_3d": True}).json(),
                         defaults(source_frames_3d=True, zoom_override_3d=True))
        self.assertContains(self.client.get("/plugins/tweakui/"), 'data-setting="source_frames_3d" checked')

    def test_the_dashboard_includes_the_task_details_and_task_controls_scripts(self):
        page = self.client.get("/dashboard/")
        self.assertContains(page, "/plugins/tweakui/task_details.js")
        self.assertContains(page, "/plugins/tweakui/task_controls.js")


    def test_every_preview_the_page_names_is_a_screenshot_in_the_previews_folder(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        self.assertIn('data-previews="/plugins/tweakui/previews/"', page)
        named = re.findall(r'data-preview="([a-z0-9-]+)"', page)
        folder = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "previews")
        shots = sorted(f[:-len(".webp")] for f in os.listdir(folder) if f.endswith(".webp"))
        self.assertIn("theme-menu", named)
        self.assertNotIn("themes", named)  # Themes shows a live sample in place of its screenshot
        for name in named:
            self.assertIn(name, shots)
        self.assertEqual(len(named), len(set(named)))
        self.assertEqual(self.client.get("/plugins/tweakui/previews/%s.webp" % named[0]).status_code,
                         status.HTTP_200_OK)

class TestFeatures(TweakUITestCase):
    """features.py, the one list of settings: what comes from it, and the rules a new tweak follows"""

    PUBLIC = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public")
    # On by default, each for its reason: the theme menu came before its setting (turning it off is the choice), and
    # Enhanced Task Details' parts are shown once Enhanced Task Details itself is turned on, and Surprise Me's Rockets
    # on Right-click keeps its right-click rockets, which came before the part (turning them off is the choice)
    ON_BY_DEFAULT = frozenset({"show_theme_menu", "task_details_times", "task_details_preset", "task_details_options",
                               "task_details_command", "task_details_step", "surprise_me_interaction"})

    def test_each_setting_is_declared_once_and_its_default_is_the_settings_default(self):
        names = [s.name for s in features.all_settings()]
        self.assertEqual(len(names), len(set(names)))
        res = self.client.get(API)
        self.assertEqual(res.json(), features.defaults())

    def test_a_new_tweak_is_off_by_default(self):
        on = {s.name for s in features.all_settings() if s.default is True}
        self.assertEqual(on, self.ON_BY_DEFAULT)

    def test_each_setting_with_a_label_has_a_description_and_a_checkbox_or_a_number_on_the_settings_page(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        for s in features.all_settings():
            if not s.label:
                continue
            if s.number:
                low, high, step = s.number
                self.assertIs(type(s.default), int, s.name)
                if s.values:
                    self.assertIn(s.default, s.values, s.name)
                else:
                    self.assertTrue(low <= s.default <= high and (s.default - low) % step == 0, s.name)
                self.assertIn('type="number" id="tweakui-%s"' % s.name, page)
            else:
                self.assertIsInstance(s.default, bool, s.name)
            self.assertTrue(s.summary, s.name)
            self.assertIn('data-setting="%s"' % s.name, page)

    def test_a_settings_parts_sit_under_it_greyed_out_while_it_is_off(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        box = page.index('data-depends="enhanced_task_details"')
        self.assertLess(page.index('data-setting="enhanced_task_details"'), box)
        for part in ("task_details_times", "task_details_step"):
            self.assertLess(box, page.index('data-setting="%s"' % part))

    def test_each_category_is_a_link_and_a_section_and_only_the_first_section_shows(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        for i, c in enumerate(features.CATEGORIES):
            self.assertIn('data-section="%s">' % c.id, page.replace(' role="tabpanel"', "").replace(" hidden", ""))
            section = re.search(r'<section id="tweakui-%s"[^>]*>' % c.id, page).group(0)
            self.assertEqual(" hidden" in section, i > 0, c.id)

    def test_each_preview_named_is_a_screenshot_in_public(self):
        for s in features.all_settings():
            if s.preview:
                self.assertTrue(os.path.isfile(os.path.join(self.PUBLIC, "previews", s.preview + ".webp")), s.preview)

    def test_the_plugin_loads_the_core_scripts_first_then_each_scripts_a_setting_needs_once(self):
        scripts = plugin_scripts()
        self.assertEqual(scripts, features.scripts())
        self.assertEqual(scripts[:3], features.CORE_SCRIPTS)
        self.assertEqual(len(scripts), len(set(scripts)))
        for s in features.all_settings():
            for name in s.scripts:
                self.assertIn(name, scripts)
                self.assertTrue(os.path.isfile(os.path.join(self.PUBLIC, name)), name)
        # A setting's scripts load in the order it gives (the 3D pick before the scripts that use it)
        for name in ("source_frames.js", "zoom_override.js"):
            self.assertLess(scripts.index("pick3d.js"), scripts.index(name))


class TestThemes(TweakUITestCase):
    def theme_css(self, client=None):
        res = (client or self.client).get("/plugins/tweakui/theme.css")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertTrue(res["Content-Type"].startswith("text/css"))
        self.assertEqual(res["Cache-Control"], "no-store")
        return res.content.decode()

    def test_every_preset_fills_all_of_webodm_s_theme_colours(self):
        from app.models import Theme
        from coreplugins.tweakui.themes import FIELDS, PRESETS
        self.assertEqual(set(FIELDS), {f.name for f in Theme._meta.fields if f.get_internal_type() != "TextField"}
                         - {"id", "name"})
        self.assertEqual(len(PRESETS), 11)
        for preset in PRESETS.values():
            self.assertEqual(set(preset["colors"]), set(FIELDS), preset["name"])
            for color in preset["colors"].values():
                self.assertRegex(color, r"^#[0-9a-f]{6}$", preset["name"])

    def test_a_user_can_choose_a_preset_and_go_back_to_webodm_s_theme(self):
        self.assertEqual(self.patch({"theme": "nord"}).json(), defaults(theme="nord"))
        self.assertEqual(self.patch({"theme": "webodm"}).json(), defaults())

    def test_webodm_s_theme_and_logged_out_users_get_an_empty_stylesheet(self):
        for css in (self.theme_css(), self.theme_css(Client())):
            self.assertNotIn("{", css)

    def test_a_preset_is_webodm_s_theme_with_the_preset_s_colours_and_every_selector_prefixed(self):
        from coreplugins.tweakui.themes import PRESETS
        self.patch({"theme": "catppuccin-mocha"})
        css = self.theme_css()
        colors = PRESETS["catppuccin-mocha"]["colors"]
        self.assertIn("html body,", css)
        self.assertIn("html #navbar-top{\n\tbackground-color: %s;" % colors["header_background"], css)
        self.assertIn(colors["secondary"], css)
        self.assertNotIn("@keyframes", css)
        self.assertNotIn("#0000FF", css)  # WebODM's colour when its theme tag finds no theme
        for rule in css.split("}"):
            head = rule.split("{")[0].strip()
            if head and not head.startswith("/*"):
                for selector in head.split(","):
                    self.assertTrue(selector.strip().startswith("html "), selector)

    def test_administration_keeps_webodm_s_own_theme_variables_and_readable_text(self):
        from coreplugins.tweakui.themes import PRESETS
        self.patch({"theme": "dracula"})
        css = self.theme_css()
        self.assertNotIn("--body-bg", css)
        self.assertIn("html .admin-area,", css)
        self.assertIn("{color: %s;}" % PRESETS["dracula"]["colors"]["secondary"], css)

    def test_dropdown_menu_items_get_the_preset_s_text_colour_over_webodm_s_hard_coded_one(self):
        from coreplugins.tweakui.themes import PRESETS
        self.patch({"theme": "nord"})
        self.assertIn("html .dropdown-menu > li > a{color: %s !important;}" % PRESETS["nord"]["colors"]["primary"],
                      self.theme_css())

    def test_a_dark_theme_inverts_the_map_s_image_icon_buttons_on_the_inverse_of_its_colours_and_a_light_one_does_not(self):
        from coreplugins.tweakui.themes import IMAGE_BUTTONS
        self.patch({"theme": "catppuccin-mocha"})  # secondary #1e1e2e, hovered (WebODM's scalebyiv 0.9) #1b1b29
        css = self.theme_css()
        for selector in IMAGE_BUTTONS:
            self.assertIn("html .leaflet-control %s," % selector if selector != IMAGE_BUTTONS[-1]
                          else "html .leaflet-control %s{filter: invert(1)" % selector, css)
        self.assertIn("{filter: invert(1); background-color: #e1e1d1 !important; border-color: #e1e1d1 !important;}", css)
        self.assertIn("objdetect-button:hover{background-color: #e4e4d6 !important;", css)
        self.patch({"theme": "catppuccin-latte"})
        self.assertNotIn("invert(1)", self.theme_css())

    def test_crop_s_icon_takes_the_button_s_text_colour_over_webodm_s_hard_coded_one(self):
        self.patch({"theme": "nord"})
        self.assertIn("html .leaflet-control.crop-button i{color: inherit;}", self.theme_css())

    def test_the_header_text_stands_out_and_light_presets_have_a_header_dark_enough_for_the_white_logo(self):
        from coreplugins.tweakui.themes import PRESETS, _luminance
        for preset in PRESETS.values():
            c = preset["colors"]
            self.assertIn(c["header_primary"], (c["primary"], c["secondary"]), preset["name"])
            self.assertLess(_luminance(c["header_background"]), 160, preset["name"])
            self.assertGreater(abs(_luminance(c["header_primary"]) - _luminance(c["header_background"])), 100,
                               preset["name"])

    def test_each_user_gets_their_own_preset(self):
        self.patch({"theme": "dracula"})
        self.assertIn("{", self.theme_css())
        self.assertNotIn("{", self.theme_css(self.login("testuser2")))

    def test_the_white_panels_get_the_preset_s_darker_colour_as_text(self):
        from coreplugins.tweakui.themes import PRESETS
        for preset, text in (("catppuccin-mocha", "secondary"), ("catppuccin-latte", "primary")):
            self.patch({"theme": preset})
            self.assertIn(".layers-control-panel,", self.theme_css())
            self.assertIn("objdetect-panel{color: %s;}" % PRESETS[preset]["colors"][text], self.theme_css())

    def test_the_themes_section_lists_webodm_s_theme_and_the_presets_with_the_saved_one_checked(self):
        res = self.client.get("/plugins/tweakui/")
        self.assertContains(res, 'href="#themes"')
        self.assertContains(res, 'value="webodm" data-setting="theme" checked', html=False)
        self.assertContains(res, 'name="theme"', count=12)
        self.assertContains(res, "Catppuccin Frapp")
        self.patch({"theme": "one-dark"})
        self.assertContains(self.client.get("/plugins/tweakui/"), 'value="one-dark" data-setting="theme" checked')

    def test_settings_js_lists_the_themes_for_the_header_menu_only_when_logged_in(self):
        from app.models import Setting
        from coreplugins.tweakui.themes import PRESETS
        themes = self.script_value(self.client.get("/plugins/tweakui/settings.js").content.decode(), "themes")
        self.assertEqual([t["id"] for t in themes], ["webodm"] + list(PRESETS))
        self.assertEqual(themes[0]["name"], "WebODM's theme")
        self.assertEqual(themes[0]["swatch"][0], Setting.objects.first().theme.secondary)
        self.assertEqual(themes[1]["swatch"][0], PRESETS["catppuccin-latte"]["colors"]["secondary"])
        self.assertIsNone(self.script_value(Client().get("/plugins/tweakui/settings.js").content.decode(), "themes"))


THEMES = "/api/plugins/tweakui/themes"


def a_theme(name="Live", **colors):
    """A theme's {name, colors}: Nord's colours, but for the given ones"""
    from coreplugins.tweakui.themes import PRESETS
    return {"name": name, "colors": dict(PRESETS["nord"]["colors"], **colors)}


class TestCustomThemes(TweakUITestCase):
    def post(self, data, client=None):
        return (client or self.client).post(THEMES, json.dumps(data), content_type="application/json")

    def put(self, theme_id, data, client=None):
        return (client or self.client).put("%s/%s" % (THEMES, theme_id), json.dumps(data),
                                           content_type="application/json")

    def test_a_user_makes_a_theme_lists_it_and_it_is_kept_in_their_own_data_store(self):
        res = self.post(a_theme("  Mine  ", primary="#ABCDEF", unknown="x"))
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        theme = res.json()
        self.assertEqual(theme["name"], "Mine")
        self.assertEqual(theme["colors"]["primary"], "#abcdef")
        self.assertNotIn("unknown", theme)
        self.assertEqual(self.client.get(THEMES).json(), [theme])
        user = User.objects.get(username="testuser")
        self.assertEqual(UserDataStore("tweakui", user).get_json("themes"), [theme])

    def test_a_theme_needs_a_name_of_up_to_60_characters_and_all_13_colours_as_rrggbb(self):
        from coreplugins.tweakui.themes import PRESETS
        colors = dict(PRESETS["nord"]["colors"])
        del colors["success"]
        for data, error in ((a_theme(""), "needs a name"), (a_theme("x" * 61), "at most 60"),
                            ({"name": "No colours"}, "needs its colours"),
                            ({"name": "Missing", "colors": colors}, "Missing colours: success"),
                            (a_theme(primary="red"), "not #rrggbb: primary"),
                            (a_theme(border="#fff"), "not #rrggbb: border"),
                            (a_theme(highlight="#ffffff;}body{x"), "not #rrggbb: highlight"),
                            (a_theme(primary="#aabbcc\n"), "not #rrggbb: primary"),
                            ([], "Expected a theme")):
            res = self.post(data)
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, data)
            self.assertIn(error, res.json()["detail"])
        self.assertEqual(self.client.get(THEMES).json(), [])
        self.assertEqual(self.post(a_theme("x" * 60)).status_code, status.HTTP_201_CREATED)

    def test_a_user_has_at_most_50_themes(self):
        user = User.objects.get(username="testuser")
        UserDataStore("tweakui", user).set_json("themes", [dict(a_theme(str(i)), id="%x" % i) for i in range(50)])
        res = self.post(a_theme())
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("at most 50", res.json()["detail"])

    def test_a_theme_is_changed_and_deleted_by_its_id(self):
        theme = self.post(a_theme()).json()
        res = self.put(theme["id"], a_theme("Renamed", primary="#000000"))
        self.assertEqual(res.json(), dict(a_theme("Renamed", primary="#000000"), id=theme["id"]))
        self.assertEqual(self.put(theme["id"], a_theme(primary="nope")).status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.client.delete("%s/%s" % (THEMES, theme["id"])).status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.client.get(THEMES).json(), [])
        self.assertEqual(self.client.delete("%s/%s" % (THEMES, theme["id"])).status_code, status.HTTP_404_NOT_FOUND)

    def test_another_user_can_neither_see_change_delete_nor_choose_a_user_s_theme(self):
        theme = self.post(a_theme()).json()
        other = self.login("testuser2")
        self.assertEqual(other.get(THEMES).json(), [])
        self.assertEqual(self.put(theme["id"], a_theme("Taken"), other).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(other.delete("%s/%s" % (THEMES, theme["id"])).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.patch({"theme": "own:" + theme["id"]}, other).status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.client.get(THEMES).json(), [theme])

    def test_logged_out_users_and_requests_without_the_csrf_token_are_refused(self):
        for res in (Client().get(THEMES), Client().post(THEMES, json.dumps(a_theme()), content_type="application/json")):
            self.assertIn(res.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))
        strict = Client(enforce_csrf_checks=True)
        strict.login(username="testuser", password="test1234")
        self.assertEqual(self.post(a_theme(), strict).status_code, status.HTTP_403_FORBIDDEN)

    def test_an_own_theme_once_chosen_is_the_user_s_stylesheet(self):
        from coreplugins.tweakui.themes import colors_css
        theme = self.post(a_theme(header_background="#123456")).json()
        self.assertEqual(self.patch({"theme": "own:" + theme["id"]}).json(), defaults(theme="own:" + theme["id"]))
        css = self.client.get("/plugins/tweakui/theme.css").content.decode()
        self.assertIn("html #navbar-top{\n\tbackground-color: #123456;", css)
        self.assertIn(colors_css(theme["colors"]), css)
        self.assertNotIn("{", self.login("testuser2").get("/plugins/tweakui/theme.css").content.decode())

    def test_a_deleted_or_unknown_own_theme_falls_back_to_webodm_s_theme(self):
        theme = self.post(a_theme()).json()
        self.patch({"theme": "own:" + theme["id"]})
        self.client.delete("%s/%s" % (THEMES, theme["id"]))
        self.assertEqual(self.client.get(API).json()["theme"], "webodm")
        self.assertNotIn("{", self.client.get("/plugins/tweakui/theme.css").content.decode())
        self.assertEqual(self.patch({"theme": "own:abc"}).status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_saved_theme_that_no_longer_passes_the_checks_is_left_out(self):
        user = User.objects.get(username="testuser")
        good = dict(a_theme("Good"), id="aa")
        UserDataStore("tweakui", user).set_json("themes", [good, dict(a_theme("Bad", primary="red"), id="bb"),
                                                           dict(a_theme("Bad id"), id="*/x"), "junk"])
        self.assertEqual(self.client.get(THEMES).json(), [good])

    def test_the_preview_is_the_stylesheet_of_the_colours_and_saves_nothing(self):
        from coreplugins.tweakui.themes import colors_css
        res = self.client.post(THEMES + "/preview", json.dumps(a_theme(primary="#010203")),
                               content_type="application/json")
        self.assertEqual(res.json(), {"css": colors_css(a_theme(primary="#010203")["colors"])})
        bad = self.client.post(THEMES + "/preview", json.dumps(a_theme(primary="x")), content_type="application/json")
        self.assertEqual(bad.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.client.get(THEMES).json(), [])

    def test_my_themes_buttons_come_below_its_heading_and_the_sample_has_its_own_frame_and_heading(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        heading = page.index('id="tweakui-themes-own"')
        self.assertLess(heading, page.index('data-theme-action="new"'))
        self.assertLess(heading, page.index('data-theme-action="import"'))
        self.assertIn('<div class="tweakui-group tweakui-sample-group theme-border-primary">', page)
        self.assertIn("Sample Form for Viewing Theme Effects", page)

    def test_the_themes_section_lists_my_themes_with_edit_and_every_theme_with_copy(self):
        res = self.client.get("/plugins/tweakui/")
        self.assertContains(res, "My Themes")
        self.assertContains(res, 'data-theme-action="new"')
        self.assertContains(res, "None yet")
        self.assertContains(res, 'data-theme-action="copy"', count=12)
        self.assertNotContains(res, 'data-theme-action="edit"')
        theme = self.post(a_theme("Mine <b>")).json()
        self.patch({"theme": "own:" + theme["id"]})
        res = self.client.get("/plugins/tweakui/")
        self.assertContains(res, 'value="own:%s" data-setting="theme" checked' % theme["id"])
        self.assertContains(res, 'data-theme-action="edit"', count=1)
        self.assertContains(res, "Mine &lt;b&gt;")
        self.assertNotContains(res, "None yet")

    def test_the_editor_has_webodm_s_13_colours_in_order_and_the_page_has_every_theme_s_colours(self):
        from coreplugins.tweakui.themes import FIELDS, PRESETS, webodm_colors
        theme = self.post(a_theme("Mine <b>")).json()
        body = self.client.get("/plugins/tweakui/").content.decode()
        self.assertEqual(re.findall(r'class="tweakui-editor-color" data-field="(\w+)"', body), list(FIELDS))
        self.assertIn("Header Background", body)
        self.assertIn("Most text, icons, and borders.", body)
        data = json.loads(re.search(r'<script id="tweakui-theme-colors" type="application/json">(.*?)</script>',
                                    body, re.DOTALL).group(1))
        self.assertEqual(list(data), ["webodm"] + list(PRESETS) + ["own:" + theme["id"]])
        self.assertEqual(data["webodm"]["colors"], webodm_colors())
        self.assertEqual(data["nord"]["colors"], PRESETS["nord"]["colors"])
        self.assertEqual(data["own:" + theme["id"]], {"name": "Mine <b>", "colors": theme["colors"]})
        self.assertNotIn("Mine <b>", body.split('id="tweakui-theme-colors"')[1].split("</script>")[0])

    def test_webodm_s_colours_are_read_as_rrggbb_from_its_theme(self):
        from app.models import Setting
        from coreplugins.tweakui.themes import webodm_colors
        theme = Setting.objects.first().theme
        theme.primary, theme.secondary, theme.border = "#ABC", "#11223344", "not a colour"
        theme.save()
        colors = webodm_colors()
        self.assertEqual((colors["primary"], colors["secondary"], colors["border"]), ("#aabbcc", "#112233", "#e7e7e7"))

    def test_settings_js_lists_the_user_s_own_themes_after_the_presets_for_the_header_menu(self):
        theme = self.post(a_theme("Mine")).json()
        themes = self.script_value(self.client.get("/plugins/tweakui/settings.js").content.decode(), "themes")
        self.assertEqual(themes[-1], {"id": "own:" + theme["id"], "name": "Mine", "group": "own",
                                      "swatch": [theme["colors"][f] for f in
                                                 ("secondary", "primary", "tertiary", "button_primary",
                                                  "header_background")]})
        self.assertEqual({t["group"] for t in themes[:-1]}, {"builtin"})
        other = self.script_value(self.login("testuser2").get("/plugins/tweakui/settings.js").content.decode(), "themes")
        self.assertEqual(len(other), 12)


    def import_(self, data, client=None):
        return (client or self.client).post(THEMES + "/import", json.dumps(data), content_type="application/json")

    def test_an_import_of_one_theme_object_adds_it(self):
        res = self.import_(a_theme("  Night  ", unknown="x"))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.json(), {"added": ["Night"], "replaced": [], "refused": []})
        [theme] = self.client.get(THEMES).json()
        self.assertEqual(theme["name"], "Night")
        self.assertEqual(theme["colors"], a_theme()["colors"])

    def test_an_import_of_a_list_replaces_by_name_keeps_the_id_and_refuses_bad_themes_with_why(self):
        mine = self.post(a_theme("Mine")).json()
        self.patch({"theme": "own:" + mine["id"]})
        colors = dict(a_theme()["colors"])
        del colors["border"]
        res = self.import_([a_theme("Mine", primary="#123456"), a_theme("New"), a_theme("Bad", primary="red"),
                            {"name": "Short", "colors": colors}, "text", a_theme("New", primary="#654321")])
        self.assertEqual(res.json(), {"added": ["New"], "replaced": ["Mine"], "refused": [
            {"index": 3, "name": "Bad", "reason": "Colours that are not #rrggbb: primary"},
            {"index": 4, "name": "Short", "reason": "Missing colours: border"},
            {"index": 5, "name": "", "reason": "Expected a theme object"}]})
        themes = self.client.get(THEMES).json()
        self.assertEqual([(t["name"], t["colors"]["primary"]) for t in themes],
                         [("Mine", "#123456"), ("New", "#654321")])
        self.assertEqual(themes[0]["id"], mine["id"])
        self.assertEqual(self.client.get("/api/plugins/tweakui/settings").json()["theme"], "own:" + mine["id"])

    def test_an_import_adds_up_to_50_themes_and_refuses_the_rest_but_still_replaces(self):
        user = User.objects.get(username="testuser")
        UserDataStore("tweakui", user).set_json("themes", [dict(a_theme(str(i)), id="%x" % i) for i in range(49)])
        res = self.import_([a_theme("A"), a_theme("B"), a_theme("0", primary="#000000")]).json()
        self.assertEqual(res["added"], ["A"])
        self.assertEqual(res["replaced"], ["0"])
        self.assertEqual(res["refused"], [{"index": 2, "name": "B", "reason": "Too many themes: at most 50"}])
        self.assertEqual(len(self.client.get(THEMES).json()), 50)

    def test_an_import_that_is_not_a_theme_or_a_list_of_them_is_refused_and_changes_nothing(self):
        for data in ([], "text", 3, [a_theme()] * 501):
            res = self.import_(data)
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, data)
        self.assertIn("at most 500", self.import_([a_theme()] * 501).json()["detail"].lower())
        self.assertEqual(self.import_([a_theme(primary="red")]).json()["added"], [])
        self.assertEqual(self.client.get(THEMES).json(), [])
        strict = Client(enforce_csrf_checks=True)
        strict.login(username="testuser", password="test1234")
        self.assertEqual(self.import_(a_theme(), strict).status_code, status.HTTP_403_FORBIDDEN)

    def test_export_downloads_the_user_s_themes_as_a_list_or_one_as_an_object_that_import_takes_back(self):
        res = self.client.get(THEMES + "/export")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res["Content-Disposition"], 'attachment; filename="tweakui-themes.json"')
        self.assertEqual(json.loads(res.content), [])
        one = self.post(a_theme("Night Sky!")).json()
        self.post(a_theme("Day"))
        exported = json.loads(self.client.get(THEMES + "/export").content)
        self.assertEqual(exported, [a_theme("Night Sky!"), a_theme("Day")])
        res = self.client.get(THEMES + "/export?id=" + one["id"])
        self.assertEqual(res["Content-Disposition"], 'attachment; filename="tweakui-theme-night-sky.json"')
        self.assertEqual(json.loads(res.content), a_theme("Night Sky!"))
        self.assertEqual(self.login("testuser2").get(THEMES + "/export?id=" + one["id"]).status_code,
                         status.HTTP_404_NOT_FOUND)
        self.assertEqual(json.loads(self.login("testuser2").get(THEMES + "/export").content), [])
        self.assertEqual(self.import_(exported).json()["replaced"], ["Night Sky!", "Day"])

    def test_my_themes_have_import_export_and_copy_json_and_my_own_also_export(self):
        res = self.client.get("/plugins/tweakui/")
        self.assertContains(res, 'data-theme-action="import"')
        self.assertContains(res, 'data-theme-action="json"', count=12)
        self.assertNotContains(res, 'href="/api/plugins/tweakui/themes/export"')
        self.assertContains(res, 'class="tweakui-group theme-border tweakui-import" data-import-path="themes/import" hidden')
        theme = self.post(a_theme("Mine")).json()
        res = self.client.get("/plugins/tweakui/")
        self.assertContains(res, 'href="/api/plugins/tweakui/themes/export"')
        self.assertContains(res, 'href="/api/plugins/tweakui/themes/export?id=%s"' % theme["id"])
        self.assertContains(res, 'data-theme-action="json"', count=13)


PUBLISHED = "/api/plugins/tweakui/published"
ADMIN_PAGE = "/plugins/tweakui/admin/"


class TestPublishedThemes(TweakUITestCase):
    def setUp(self):
        super().setUp()
        self.admin = self.login("testsuperuser")
        User.objects.create_user(username="teststaff", password="test1234", is_staff=True)

    def own_theme(self, name, client=None, **colors):
        return (client or self.admin).post(THEMES, json.dumps(a_theme(name, **colors)),
                                           content_type="application/json").json()

    def publish(self, theme_id, client=None):
        return (client or self.admin).post(PUBLISHED, json.dumps({"id": theme_id}), content_type="application/json")

    def import_(self, data, client=None):
        return (client or self.admin).post(PUBLISHED + "/import", json.dumps(data), content_type="application/json")

    def test_only_superusers_see_the_page_and_change_published_themes(self):
        theme = self.own_theme("Mine", self.client)
        for client in (self.client, self.login("teststaff")):
            self.assertEqual(client.get(ADMIN_PAGE).status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(client.get(PUBLISHED).status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(self.publish(theme["id"], client).status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(self.import_(a_theme(), client).status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(client.get(PUBLISHED + "/export").status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(client.delete(PUBLISHED + "/abc").status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(Client().get(ADMIN_PAGE).status_code, status.HTTP_302_FOUND)
        self.assertEqual(self.admin.get(ADMIN_PAGE).status_code, status.HTTP_200_OK)
        self.assertEqual(self.admin.get(PUBLISHED).json(), [])
        strict = Client(enforce_csrf_checks=True)
        strict.login(username="testsuperuser", password="test1234")
        self.assertEqual(self.import_(a_theme(), strict).status_code, status.HTTP_403_FORBIDDEN)

    def test_settings_js_tells_only_superusers_to_add_the_administration_link(self):
        body = self.admin.get("/plugins/tweakui/settings.js").content.decode()
        self.assertIs(self.script_value(body, "superuser"), True)
        for client in (self.client, self.login("teststaff"), Client()):
            body = client.get("/plugins/tweakui/settings.js").content.decode()
            self.assertIsNone(self.script_value(body, "superuser"))

    def test_publishing_copies_an_own_theme_and_replaces_a_published_one_of_the_same_name(self):
        mine = self.own_theme("Night")
        res = self.publish(mine["id"])
        self.assertEqual(res.status_code, status.HTTP_201_CREATED)
        published = res.json()["theme"]
        self.assertNotEqual(published["id"], mine["id"])
        self.assertEqual((published["name"], published["colors"]), ("Night", mine["colors"]))
        self.admin.put("%s/%s" % (THEMES, mine["id"]), json.dumps(a_theme("Night", primary="#123456")),
                       content_type="application/json")
        self.assertEqual(self.admin.get(PUBLISHED).json()[0]["colors"]["primary"], mine["colors"]["primary"])
        res = self.publish(mine["id"])
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.json(), {"theme": dict(published, colors=dict(published["colors"], primary="#123456")),
                                      "replaced": True})
        self.assertEqual(len(self.admin.get(PUBLISHED).json()), 1)
        other = self.own_theme("Theirs", self.login("testuser2"))
        self.assertEqual(self.publish(other["id"]).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.publish(None).status_code, status.HTTP_400_BAD_REQUEST)

    def test_every_user_can_list_choose_and_copy_a_published_theme_but_not_change_it(self):
        published = self.publish(self.own_theme("Shared", primary="#abcdef")["id"]).json()["theme"]
        theme_id = "published:" + published["id"]
        listed = self.script_value(self.client.get("/plugins/tweakui/settings.js").content.decode(), "themes")
        self.assertEqual([t["group"] for t in listed[-1:]], ["published"])
        self.assertEqual(listed[-1]["id"], theme_id)
        own = self.own_theme("Mine", self.client)
        listed = self.script_value(self.client.get("/plugins/tweakui/settings.js").content.decode(), "themes")
        self.assertEqual([t["group"] for t in listed[-2:]], ["published", "own"])
        self.assertEqual(self.patch({"theme": theme_id}).status_code, status.HTTP_200_OK)
        css = self.client.get("/plugins/tweakui/theme.css").content.decode()
        self.assertIn("/* TweakUI theme: %s */" % theme_id, css)
        self.assertIn("#abcdef", css)
        self.assertEqual(self.client.put("%s/%s" % (THEMES, published["id"]), json.dumps(a_theme("X")),
                                         content_type="application/json").status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.client.delete("%s/%s" % (THEMES, published["id"])).status_code,
                         status.HTTP_404_NOT_FOUND)
        page = self.client.get("/plugins/tweakui/")
        self.assertContains(page, 'id="tweakui-themes-published"')
        self.assertContains(page, 'data-theme-id="%s"' % theme_id)
        self.assertContains(page, 'data-theme-action="edit"', count=1)  # only Mine
        self.assertEqual(page.context["theme_colors"][theme_id]["colors"]["primary"], "#abcdef")
        self.assertIn("own:" + own["id"], page.context["theme_colors"])
        self.assertEqual(self.patch({"theme": "published:abc"}).status_code, status.HTTP_400_BAD_REQUEST)

    def test_the_published_group_shows_only_when_there_are_published_themes(self):
        self.assertNotContains(self.client.get("/plugins/tweakui/"), 'id="tweakui-themes-published"')

    def test_a_deleted_published_theme_falls_back_to_webodm_s_theme(self):
        published = self.publish(self.own_theme("Gone")["id"]).json()["theme"]
        self.patch({"theme": "published:" + published["id"]})
        self.assertEqual(self.admin.delete("%s/%s" % (PUBLISHED, published["id"])).status_code,
                         status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.admin.delete("%s/%s" % (PUBLISHED, published["id"])).status_code,
                         status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.client.get(API).json()["theme"], "webodm")
        self.assertEqual(self.client.get("/plugins/tweakui/theme.css").content.decode(),
                         "/* TweakUI theme: webodm */\n")

    def test_import_and_export_of_published_themes_replace_by_name_and_round_trip(self):
        self.publish(self.own_theme("Night")["id"])
        res = self.import_([a_theme("Night", primary="#111111"), a_theme("Day"), a_theme("Bad", primary="red")])
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.json(), {"added": ["Day"], "replaced": ["Night"], "refused": [
            {"index": 3, "name": "Bad", "reason": "Colours that are not #rrggbb: primary"}]})
        self.assertEqual(self.client.get(THEMES).json(), [])  # not into anyone's own
        res = self.admin.get(PUBLISHED + "/export")
        self.assertEqual(res["Content-Disposition"], 'attachment; filename="tweakui-published-themes.json"')
        exported = json.loads(res.content)
        self.assertEqual(exported, [a_theme("Night", primary="#111111"), a_theme("Day")])
        day = self.admin.get(PUBLISHED).json()[1]
        res = self.admin.get(PUBLISHED + "/export?id=" + day["id"])
        self.assertEqual(res["Content-Disposition"], 'attachment; filename="tweakui-published-theme-day.json"')
        self.assertEqual(json.loads(res.content), a_theme("Day"))
        self.assertEqual(self.admin.get(PUBLISHED + "/export?id=abc").status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.import_(exported).json()["replaced"], ["Night", "Day"])
        self.assertEqual(self.import_("text").status_code, status.HTTP_400_BAD_REQUEST)

    def test_at_most_50_published_themes(self):
        from app.plugins.data_store import GlobalDataStore
        GlobalDataStore("tweakui").set_json("published_themes",
                                            [dict(a_theme(str(i)), id="%x" % i) for i in range(50)])
        res = self.publish(self.own_theme("One more")["id"])
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.json()["detail"], "Too many themes: at most 50")
        self.assertEqual(self.publish(self.own_theme("0", primary="#000000")["id"]).status_code, status.HTTP_200_OK)

    def test_the_page_lists_published_themes_with_their_actions_and_the_superuser_s_own_to_publish(self):
        res = self.admin.get(ADMIN_PAGE)
        self.assertContains(res, "None yet")
        self.assertContains(res, "You have no themes of your own yet")
        self.assertContains(res, 'data-import-path="published/import"')
        self.assertNotContains(res, 'href="/api/plugins/tweakui/published/export"')
        mine = self.own_theme("Night")
        published = self.publish(mine["id"]).json()["theme"]
        res = self.admin.get(ADMIN_PAGE)
        self.assertContains(res, 'data-theme-id="published:%s"' % published["id"])
        self.assertContains(res, 'href="/api/plugins/tweakui/published/export"')
        self.assertContains(res, 'href="/api/plugins/tweakui/published/export?id=%s"' % published["id"])
        self.assertContains(res, 'data-theme-action="delete"', count=1)
        self.assertContains(res, 'data-theme-action="json"', count=1)
        self.assertContains(res, '<option value="%s">Night</option>' % mine["id"])
        self.assertIn("published:" + published["id"], res.context["theme_colors"])

    def test_the_published_themes_are_a_section_of_administration_tweakui_with_both_scripts(self):
        body = self.admin.get(ADMIN_PAGE).content.decode()
        self.assertLess(body.index("Available to Users"), body.index('id="published-themes">Published Themes<'))
        self.assertLess(body.index('id="published-themes"'), body.index('id="tweakui-published"'))
        self.assertIn("admin_page.js", body)
        self.assertIn("theme_editor.js", body)
        self.assertIn('id="tweakui-theme-colors"', body)

    def test_the_old_tweakui_themes_address_leads_to_the_section(self):
        for client in (self.admin, Client()):
            res = client.get("/plugins/tweakui/admin/themes/")
            self.assertEqual(res.status_code, status.HTTP_302_FOUND)
            self.assertEqual(res["Location"], "/plugins/tweakui/admin/#published-themes")


class TestSourceFrames(TweakUITestCase):
    """Two cameras 100 m above flat ground (a DSM at 20 m), looking straight down, 30 m apart in x: each photo is
    4000 x 3000 px with a focal of 0.8 (of its largest side), so it shows the ground 62.5 m either side in x"""
    X, Y, EPSG = 500000.0, 4600000.0, 32616
    DOWN = (math.pi, 0, 0)

    def setUp(self):
        super().setUp()
        self.user = User.objects.get(username="testuser")
        self.project = Project.objects.create(owner=self.user, name="Source Frames test")
        self.task = Task.objects.create(project=self.project, name="Cameras", epsg=self.EPSG,
                                        available_assets=["shots.geojson", "cameras.json", "dsm.tif"])
        self.url = "/api/plugins/tweakui/frames/%s/%s" % (self.project.id, self.task.id)
        os.makedirs(self.task.assets_path("odm_report"), exist_ok=True)
        os.makedirs(self.task.assets_path("odm_dem"), exist_ok=True)
        shots = {"type": "FeatureCollection", "features": [
            self.shot("a.jpg", self.X, 1000), self.shot("b.jpg", self.X + 30, 1001)]}
        with open(self.task.assets_path("odm_report", "shots.geojson"), "w") as f:
            json.dump(shots, f)
        with open(self.task.assets_path("cameras.json"), "w") as f:
            json.dump({"test 4000 3000 brown 0.8": {"projection_type": "brown", "width": 4000, "height": 3000,
                                                    "focal_x": 0.8, "focal_y": 0.8, "c_x": 0, "c_y": 0,
                                                    "k1": 0, "k2": 0, "k3": 0, "p1": 0, "p2": 0}}, f)
        self.write_dsm(20.0)

    def tearDown(self):
        path = self.task.task_path()
        if os.path.isdir(path) and str(self.task.id) in path:
            shutil.rmtree(path)
        super().tearDown()

    def shot(self, name, x, time):
        return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [0, 0, 120.0]},
                "properties": {"filename": name, "camera": "v2 test 4000 3000 brown 0.8", "focal": 0.8,
                               "width": 4000, "height": 3000, "capture_time": time,
                               "translation": [x, self.Y, 120.0], "rotation": list(self.DOWN)}}

    def write_dsm(self, height):
        import numpy
        import rasterio
        from rasterio.transform import from_origin
        with rasterio.open(self.task.assets_path("odm_dem", "dsm.tif"), "w", driver="GTiff", width=300, height=300,
                           count=1, dtype="float32", crs="EPSG:%s" % self.EPSG, nodata=-9999.0,
                           transform=from_origin(self.X - 150, self.Y + 150, 1, 1)) as dsm:
            dsm.write(numpy.full((1, 300, 300), height, dtype="float32"))

    def post(self, data, client=None, url=None):
        return (client or self.client).post(url or self.url, json.dumps(data), content_type="application/json")

    def lnglat(self, x, y):
        from pyproj import Transformer
        return list(Transformer.from_crs("EPSG:%s" % self.EPSG, "EPSG:4326", always_xy=True).transform(x, y))

    def test_shots_without_a_size_or_a_pose_are_left_out_and_the_others_still_found(self):
        broken = [self.shot("no-size.jpg", self.X, 1), self.shot("no-pose.jpg", self.X, 2),
                  self.shot("bad-rotation.jpg", self.X, 3), "not a shot", {"properties": None}]
        del broken[0]["properties"]["width"]
        del broken[1]["properties"]["translation"]
        broken[2]["properties"]["rotation"] = "down"
        shots = {"type": "FeatureCollection", "features": broken + [self.shot("a.jpg", self.X, 1000)]}
        with open(self.task.assets_path("odm_report", "shots.geojson"), "w") as f:
            json.dump(shots, f)
        res = self.post({"type": "Point", "coordinates": self.lnglat(self.X, self.Y)})
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual([f["filename"] for f in res.json()["frames"]], ["a.jpg"])

    def test_a_cameras_file_that_is_not_an_object_finds_no_photo(self):
        with open(self.task.assets_path("cameras.json"), "w") as f:
            json.dump(["not", "cameras"], f)
        res = self.post({"type": "Point", "coordinates": self.lnglat(self.X, self.Y)})
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.json()["frames"], [])

    def test_a_spots_photos_are_those_that_show_it_nearest_their_centre_first(self):
        res = self.post({"type": "Point", "coordinates": self.lnglat(self.X, self.Y)})
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        found = res.json()["frames"]
        self.assertEqual([f["filename"] for f in found], ["a.jpg", "b.jpg"])
        # Below camera a: its photo's centre; 30 m from b at 100 m: 0.8 * 0.3 of the width left of its centre
        self.assertEqual(found[0]["spot"], [0.5, 0.5])
        self.assertAlmostEqual(found[1]["spot"][0], 0.5 - 0.8 * 0.3, places=3)
        self.assertEqual(found[0]["capture_time"], 1000)
        self.assertEqual(found[0]["altitude"], 120.0)
        # 70 m from a (out of its photo), 40 m from b
        found = self.post({"type": "Point", "coordinates": self.lnglat(self.X + 70, self.Y)}).json()["frames"]
        self.assertEqual([f["filename"] for f in found], ["b.jpg"])
        # Far away: none
        self.assertEqual(self.post({"type": "Point", "coordinates": self.lnglat(self.X + 500, self.Y)}).json(),
                         {"frames": []})

    def test_the_ground_height_comes_from_the_dsm_else_the_point_clouds_mean_height(self):
        # Ground 50 m higher: 70 m below the cameras, so 46 m from a is still in its photo (0.8 * 46 / 70 < 0.5 + ...)
        self.write_dsm(50.0)
        found = self.post({"type": "Point", "coordinates": self.lnglat(self.X + 40, self.Y)}).json()["frames"]
        self.assertAlmostEqual(found[-1]["spot"][0], 0.5 + 0.8 * 40 / 70, places=3)
        os.remove(self.task.assets_path("odm_dem", "dsm.tif"))
        res = self.post({"type": "Point", "coordinates": self.lnglat(self.X, self.Y)})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("no ground height", res.json()["detail"])
        os.makedirs(self.task.assets_path("entwine_pointcloud"), exist_ok=True)
        with open(self.task.assets_path("entwine_pointcloud", "ept.json"), "w") as f:
            json.dump({"schema": [{"name": "Z", "mean": 50.0}]}, f)
        found = self.post({"type": "Point", "coordinates": self.lnglat(self.X + 40, self.Y)}).json()["frames"]
        self.assertAlmostEqual(found[-1]["spot"][0], 0.5 + 0.8 * 40 / 70, places=3)

    def test_a_3d_pick_gives_its_own_height_in_the_tasks_coordinates(self):
        # Picked on a roof 60 m below the cameras: 30 m from b is 0.8 * 30 / 60 from its centre
        found = self.post({"type": "Point", "coordinates": [self.X, self.Y, 60.0], "crs": "task"}).json()["frames"]
        self.assertAlmostEqual(found[1]["spot"][0], 0.5 - 0.8 * 0.5, places=3)
        res = self.post({"type": "Point", "coordinates": [self.X, self.Y], "crs": "task"})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_the_tasks_files_are_read_as_utf_8_whatever_the_system_s_encoding(self):
        # ODM writes them in UTF-8; Windows' default encoding is cp1252, which the patch makes open()'s default
        path = self.task.assets_path("cameras.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump({"Caméra 4000 3000 brown 0.8": {"width": 4000}}, f, ensure_ascii=False)

        def windows_open(file, mode="r", **kwargs):
            return open(file, mode, **dict({"encoding": "cp1252"}, **kwargs))
        with mock.patch("coreplugins.tweakui.frames.open", windows_open, create=True):
            self.assertEqual(frames.load_json(path), {"Caméra 4000 3000 brown 0.8": {"width": 4000}})

    def test_anything_but_a_spot_and_tasks_without_cameras_are_refused(self):
        ring = [self.lnglat(x, y) for x, y in ((self.X, self.Y), (self.X + 9, self.Y), (self.X, self.Y + 9), (self.X, self.Y))]
        for data in ({}, {"type": "LineString", "coordinates": [[0, 0], [1, 1]]}, {"type": "Point", "coordinates": "x"},
                     {"type": "Polygon", "coordinates": [ring]}, {"type": "Point", "coordinates": [0, 0, 0, 0]},
                     {"type": "Point", "coordinates": [0, 0], "crs": "EPSG:4326"}):
            self.assertEqual(self.post(data).status_code, status.HTTP_400_BAD_REQUEST, data)
        self.task.available_assets = ["orthophoto.tif"]
        self.task.save()
        res = self.post({"type": "Point", "coordinates": self.lnglat(self.X, self.Y)})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.json()["detail"], "This task has no cameras")

    def test_only_those_who_can_see_the_task_find_its_photos(self):
        point = {"type": "Point", "coordinates": self.lnglat(self.X, self.Y)}
        self.assertEqual(self.post(point, client=self.login("testuser2")).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.post(point, client=Client()).status_code, status.HTTP_404_NOT_FOUND)
        other = Project.objects.create(owner=self.user, name="Other")
        url = "/api/plugins/tweakui/frames/%s/%s" % (other.id, self.task.id)
        self.assertEqual(self.post(point, url=url).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.client.get(self.url).status_code, status.HTTP_405_METHOD_NOT_ALLOWED)


class TestStorage(TweakUITestCase):
    """testuser owns "User Test Project" (BootTestCase's, no tasks) and two projects of tasks of known sizes;
    testuser2 and testsuperuser own a project each"""
    MB = 1024 * 1024

    def setUp(self):
        super().setUp()
        from app import pending_actions
        from nodeodm import status_codes
        self.user = User.objects.get(username="testuser")
        self.big = Project.objects.create(owner=self.user, name="Big")
        self.small = Project.objects.create(owner=self.user, name="Small")
        self.done = Task.objects.create(project=self.big, name="Done", status=status_codes.COMPLETED, size=300.0)
        self.failed = Task.objects.create(project=self.big, name="Failed", status=status_codes.FAILED, size=20.0)
        self.compacted = Task.objects.create(project=self.small, name="Compacted", status=status_codes.COMPLETED,
                                             compacted=True, size=10.0)
        self.removing = Task.objects.create(project=self.small, name="Going", status=status_codes.CANCELED,
                                            pending_action=pending_actions.REMOVE, size=5.0)
        self.importing = Task.objects.create(project=self.small, name="Arriving", status=status_codes.RUNNING,
                                             pending_action=pending_actions.IMPORT, size=0.0)
        self.other = Project.objects.create(owner=User.objects.get(username="testuser2"), name="Theirs")
        self.theirs = Task.objects.create(project=self.other, name="Theirs", status=status_codes.COMPLETED, size=50.0)

    def tearDown(self):
        for task in (self.done, self.failed, self.compacted, self.removing, self.importing, self.theirs):
            path = task.task_path()
            if os.path.isdir(path) and str(task.id) in path:
                shutil.rmtree(path)
        super().tearDown()

    def report(self, client=None):
        res = (client or self.client).get("/api/plugins/tweakui/storage")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        return res.json()

    def write(self, path, size):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(b"x" * size)

    def test_a_user_sees_the_projects_they_own_largest_first_with_their_tasks_and_sizes(self):
        r = self.report()
        self.assertFalse(r["admin"])
        self.assertEqual(r["others"], [])
        self.assertEqual(r["me"]["user"]["username"], "testuser")
        self.assertEqual([p["name"] for p in r["me"]["projects"]], ["Big", "Small", "User Test Project"])
        big = r["me"]["projects"][0]
        self.assertEqual(big["size"], 320 * self.MB)
        self.assertEqual([(t["name"], t["size"], t["mark"]) for t in big["tasks"]],
                         [("Done", 300 * self.MB, "compactable"), ("Failed", 20 * self.MB, "failed")])
        small = r["me"]["projects"][1]["tasks"]
        self.assertEqual([(t["name"], t["mark"], t["compacted"]) for t in small],
                         [("Compacted", None, True), ("Going", "removing", False), ("Arriving", "importing", False)])
        self.assertEqual(r["me"]["used"], 335 * self.MB)
        self.assertIsNone(r["me"]["quota"])
        self.assertNotIn("Theirs", json.dumps(r))

    def test_the_quota_is_the_users_and_a_shared_project_is_not_listed(self):
        from guardian.shortcuts import assign_perm
        profile = self.user.profile
        profile.quota = 1000
        profile.save()
        assign_perm("view_project", self.user, self.other)
        r = self.report()
        self.assertEqual(r["me"]["quota"], 1000 * self.MB)
        self.assertNotIn("Theirs", [p["name"] for p in r["me"]["projects"]])

    def test_a_project_being_deleted_is_not_listed(self):
        self.small.deleting = True
        self.small.save()
        self.assertNotIn("Small", [p["name"] for p in self.report()["me"]["projects"]])

    def test_an_admin_also_sees_every_other_user_who_owns_a_project_largest_first(self):
        r = self.report(self.login("testsuperuser"))
        self.assertTrue(r["admin"])
        self.assertEqual(r["me"]["user"]["username"], "testsuperuser")
        self.assertEqual([s["user"]["username"] for s in r["others"]], ["testuser", "testuser2"])
        self.assertEqual(r["others"][0]["used"], 335 * self.MB)
        self.assertEqual([p["name"] for p in r["others"][1]["projects"]], ["Theirs", "User 2 Test Project"])

    def test_an_admins_report_takes_as_many_queries_however_many_projects_and_tasks_there_are(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        client = self.login("testsuperuser")
        with CaptureQueriesContext(connection) as before:
            self.report(client)
        for i in range(3):
            project = Project.objects.create(owner=User.objects.get(username="testuser2"), name="More %d" % i)
            Task.objects.create(project=project, name="More", size=1.0)
        with CaptureQueriesContext(connection) as after:
            r = self.report(client)
        self.assertEqual(len(after), len(before))
        self.assertEqual(r["others"][1]["used"], 53 * self.MB)
        self.assertEqual(len(r["others"][1]["projects"]), 5)

    def test_a_tasks_breakdown_sorts_its_files_by_kind(self):
        self.write(os.path.join(self.done.task_path(), "a.jpg"), 1000)
        self.write(os.path.join(self.done.task_path(), "b.jpg"), 500)
        self.write(self.done.assets_path("odm_orthophoto", "odm_orthophoto.tif"), 300)
        self.write(self.done.assets_path("odm_dem", "dsm.tif"), 200)
        self.write(self.done.assets_path("entwine_pointcloud", "ept.json"), 40)
        self.write(self.done.assets_path("odm_georeferencing", "odm_georeferenced_model.laz"), 60)
        self.write(self.done.assets_path("odm_texturing", "odm_textured_model_geo.obj"), 70)
        self.write(self.done.assets_path("all.zip"), 5)
        self.write(self.done.assets_path("odm_report", "report.pdf"), 7)
        self.write(os.path.join(self.done.task_path(), "data", "x"), 3)
        res = self.client.get("/api/plugins/tweakui/storage/%s/%s" % (self.big.id, self.done.id))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.json()["kinds"], {"photos": 1500, "orthophoto": 300, "elevation": 200,
                                               "point_cloud": 100, "textured_model": 70, "other": 15})
        self.assertEqual(res.json()["size"], 300 * self.MB)

    def test_a_breakdown_is_for_the_owner_and_admins_only(self):
        url = "/api/plugins/tweakui/storage/%s/%s" % (self.other.id, self.theirs.id)
        self.assertEqual(self.client.get(url).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.login("testuser2").get(url).status_code, status.HTTP_200_OK)
        self.assertEqual(self.login("testsuperuser").get(url).json()["kinds"]["photos"], 0)
        wrong = "/api/plugins/tweakui/storage/%s/%s" % (self.big.id, self.theirs.id)
        self.assertEqual(self.login("testuser2").get(wrong).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(Client().get("/api/plugins/tweakui/storage").status_code, status.HTTP_403_FORBIDDEN)

    def test_a_task_id_that_is_not_a_uuid_is_not_found(self):
        res = self.client.get("/api/plugins/tweakui/storage/%s/not-a-uuid" % self.big.id)
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)

    def test_an_assets_folder_that_cannot_be_read_counts_as_nothing(self):
        self.write(os.path.join(self.done.task_path(), "a.jpg"), 1000)
        self.write(self.done.assets_path("odm_dem", "dsm.tif"), 200)
        scandir = os.scandir

        def refuse_assets(path):
            if str(path).endswith("assets"):
                raise PermissionError(path)
            return scandir(path)

        with mock.patch("coreplugins.tweakui.storage.os.scandir", side_effect=refuse_assets):
            res = self.client.get("/api/plugins/tweakui/storage/%s/%s" % (self.big.id, self.done.id))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.json()["kinds"]["photos"], 1000)
        self.assertEqual(res.json()["kinds"]["elevation"], 0)

    def test_the_setting_is_off_by_default_in_the_diagnostic_section_and_the_page_says_where_to_turn_it_on(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        self.assertIn('href="#diagnostic"', page)
        section = page[page.index('<section id="tweakui-diagnostic"'):]
        self.assertIn('data-setting="storage_view">', section[:section.index("</section>")])
        off = self.client.get("/plugins/tweakui/storage/")
        self.assertEqual(off.status_code, status.HTTP_200_OK)
        self.assertContains(off, 'href="/plugins/tweakui/#diagnostic"')
        self.assertNotContains(off, "storage_page.js")
        self.assertEqual(self.patch({"storage_view": True}).json(), defaults(storage_view=True))
        on = self.client.get("/plugins/tweakui/storage/")
        self.assertContains(on, "storage_page.js")
        self.assertContains(on, 'data-api="/api/plugins/tweakui/"')
        self.assertContains(on, "csrfmiddlewaretoken")
        self.assertNotContains(on, "comment %}")
        self.assertEqual(self.script_settings(self.client)["storage_view"], True)
        self.assertEqual(Client().get("/plugins/tweakui/storage/").status_code, status.HTTP_302_FOUND)


class FakeInfo:
    """What pyodx's Node.info() gives for a node"""
    def __init__(self, **values):
        self.__dict__.update({"version": "2.4.0", "task_queue_count": 0, "total_memory": 64 * GB,
                              "available_memory": 48 * GB, "cpu_cores": 16, "max_images": None,
                              "max_parallel_tasks": 1, "engine": "odx", "engine_version": "3.8.5"}, **values)


GB = 1024 ** 3


class TestPerformance(TweakUITestCase):
    """testuser owns a project of completed tasks of known photos and times (one with a stats.json); testuser2 owns
    one; the processing nodes are asked through a mocked pyodx"""

    def setUp(self):
        super().setUp()
        from nodeodm import status_codes
        from nodeodm.models import ProcessingNode
        from guardian.shortcuts import assign_perm
        self.user = User.objects.get(username="testuser")
        self.project = Project.objects.create(owner=self.user, name="Flights")
        self.node = ProcessingNode.objects.create(hostname="big-node", port=3000, label="Big Node")
        self.small = ProcessingNode.objects.create(hostname="small-node", port=3000)
        self.hidden = ProcessingNode.objects.create(hostname="hidden-node", port=3000)
        for n in (self.node, self.small):
            assign_perm("view_processingnode", self.user, n)
        # Oldest first: 2, 2, 4 and 4 seconds a photo, then a running one and one without a time
        self.tasks = []
        for i, (images, ms) in enumerate([(100, 200000), (100, 200000), (200, 800000), (300, 1200000)]):
            self.tasks.append(Task.objects.create(project=self.project, name="T%d" % i, status=status_codes.COMPLETED,
                                                  images_count=images, processing_time=ms, processing_node=self.node))
        self.running = Task.objects.create(project=self.project, name="Running", status=status_codes.RUNNING,
                                           images_count=50)
        self.untimed = Task.objects.create(project=self.project, name="Untimed", status=status_codes.COMPLETED,
                                           images_count=0, processing_time=-1)
        self.other = Project.objects.create(owner=User.objects.get(username="testuser2"), name="Theirs")
        self.theirs = Task.objects.create(project=self.other, name="Theirs", status=status_codes.COMPLETED,
                                          images_count=2000, processing_time=4000000)
        stats = self.tasks[-1].assets_path("odm_report")
        os.makedirs(stats, exist_ok=True)
        with open(os.path.join(stats, "stats.json"), "w") as f:
            json.dump({"processing_statistics": {"steps_times": {"Feature Extraction": 30.5, "Reconstruction": 90.0,
                                                                 "Total Time": 130.0}},
                       "odm_processing_statistics": {"average_gsd": 1.5}}, f)
        self.patch({"performance_view": True})

    def tearDown(self):
        for task in self.tasks + [self.running, self.untimed, self.theirs]:
            path = task.task_path()
            if os.path.isdir(path) and str(task.id) in path:
                shutil.rmtree(path)
        super().tearDown()

    def report(self, infos=None, client=None):
        """The report, each node answering with infos[hostname] (a FakeInfo), or not at all when it has none"""
        from pyodx import exceptions as odx_exceptions
        infos = {"big-node": FakeInfo(), "small-node": FakeInfo(total_memory=8 * GB, available_memory=2 * GB,
                                                                  task_queue_count=3)} if infos is None else infos

        def api_client(node, timeout=30):
            client = mock.Mock()
            if node.hostname in infos:
                client.info.return_value = infos[node.hostname]
            else:
                client.info.side_effect = odx_exceptions.NodeConnectionError("refused")
            return client

        with mock.patch("nodeodm.models.ProcessingNode.api_client", autospec=True, side_effect=api_client):
            res = (client or self.client).get("/api/plugins/tweakui/performance")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        return res.json()

    def test_the_nodes_the_user_may_use_are_asked_and_report_their_cores_memory_and_queue(self):
        r = self.report()
        self.assertEqual([n["name"] for n in r["nodes"]], ["Big Node", "small-node:3000"])
        big = r["nodes"][0]
        self.assertEqual((big["online"], big["cpu_cores"], big["total_memory"], big["available_memory"], big["queue"],
                          big["max_parallel_tasks"], big["engine"], big["engine_version"]),
                         (True, 16, 64 * GB, 48 * GB, 0, 1, "odx", "3.8.5"))
        self.assertEqual(big["suits_images"], 1500)
        self.assertEqual(r["nodes"][1]["suits_images"], 110)

    def test_a_node_that_does_not_answer_is_shown_as_such_with_what_webodm_last_stored(self):
        r = self.report({"big-node": FakeInfo()})
        small = r["nodes"][1]
        self.assertEqual((small["online"], small["total_memory"], small["suits_images"]), (False, None, None))
        self.assertIn({"level": "warning", "text": "small-node:3000 is not answering."}, r["verdicts"])
        none = self.report({})
        self.assertEqual(none["verdicts"][0]["level"], "danger")
        self.assertIn("No processing node is answering", none["verdicts"][0]["text"])

    def test_a_user_with_no_node_is_told_no_task_can_be_processed(self):
        r = self.report(client=self.login("testuser2"))
        self.assertEqual(r["nodes"], [])
        self.assertEqual(r["verdicts"][0]["level"], "danger")

    def test_the_recent_tasks_are_the_users_finished_ones_newest_first_with_time_per_photo_and_slowest_step(self):
        r = self.report()
        self.assertFalse(r["admin"])
        self.assertEqual([t["name"] for t in r["tasks"]], ["Untimed", "T3", "T2", "T1", "T0"])
        t3 = r["tasks"][1]
        self.assertEqual((t3["images"], t3["seconds"], t3["seconds_per_image"], t3["node"], t3["owner"]),
                         (300, 1200.0, 4.0, "Big Node", None))
        self.assertEqual(t3["slowest_step"], {"name": "Reconstruction", "seconds": 90.0})
        self.assertEqual(t3["average_gsd"], 1.5)
        untimed = r["tasks"][0]
        self.assertEqual((untimed["seconds"], untimed["seconds_per_image"], untimed["slowest_step"]), (None, None, None))
        self.assertEqual(r["largest"], 300)

    def test_each_task_says_whether_it_can_be_restarted_and_has_a_report_for_its_actions_menu(self):
        from app import pending_actions
        Task.objects.filter(pk=self.tasks[0].pk).update(import_url="file://external")
        Task.objects.filter(pk=self.tasks[1].pk).update(compacted=True)
        Task.objects.filter(pk=self.tasks[2].pk).update(pending_action=pending_actions.RESTART)
        Task.objects.filter(pk=self.tasks[3].pk).update(available_assets=["report.pdf", "orthophoto.tif"])
        tasks = {t["name"]: t for t in self.report()["tasks"]}
        self.assertEqual({n: tasks[n]["can_restart"] for n in tasks},
                         {"T0": False, "T1": False, "T2": False, "T3": True, "Untimed": False})
        self.assertEqual({n: tasks[n]["report"] for n in tasks},
                         {"T0": False, "T1": False, "T2": False, "T3": True, "Untimed": False})

    def test_restart_is_offered_only_to_those_who_may_change_the_project(self):
        from guardian.shortcuts import assign_perm
        from coreplugins.tweakui import performance
        other = User.objects.get(username="testuser2")
        task = Task.objects.select_related("project").get(pk=self.tasks[3].pk)
        self.assertTrue(performance.can_restart(task, self.user))
        self.assertFalse(performance.can_restart(task, other))
        assign_perm("view_project", other, self.project)
        self.assertFalse(performance.can_restart(task, other))
        assign_perm("change_project", other, self.project)
        self.assertTrue(performance.can_restart(task, User.objects.get(username="testuser2")))

    def test_the_trend_compares_the_newer_half_with_the_older_by_median_time_per_photo(self):
        trend = self.report()["trend"]
        self.assertEqual((trend["recent"], trend["earlier"], trend["change"], trend["same"]), (4.0, 2.0, 1.0, False))
        from coreplugins.tweakui import performance
        self.assertIsNone(performance.trend([{"seconds_per_image": 2}] * 3))
        self.assertTrue(performance.trend([{"seconds_per_image": s} for s in (2.1, 2.0, 2.0, 2.0)])["same"])

    def test_an_admin_sees_every_users_tasks_and_the_largest_on_the_server(self):
        r = self.report(client=self.login("testsuperuser"))
        self.assertTrue(r["admin"])
        theirs = next(t for t in r["tasks"] if t["name"] == "Theirs")
        self.assertEqual(theirs["owner"], "testuser2")
        self.assertEqual(r["largest"], 2000)
        self.assertIn("hidden-node:3000", [n["name"] for n in r["nodes"]])

    def test_the_verdicts_weigh_memory_queue_and_disk_against_webodms_requirements(self):
        r = self.report()
        texts = [v["text"] for v in r["verdicts"]]
        self.assertIn("Big Node has enough memory for your largest task (300 photos, about 19 GB).", texts)
        self.assertIn("2 tasks are waiting on small-node:3000: it processes 1 at a time.", texts)
        self.assertIn("Big Node suits about 1,500 photos per task (64 GB of memory).", texts)
        self.assertIn("small-node:3000 suits about 110 photos per task (8.0 GB of memory).", texts)
        levels = [v["level"] for v in r["verdicts"]]
        self.assertEqual(levels, sorted(levels, key=["danger", "warning", "success"].index))
        too_small = self.report({"big-node": FakeInfo(total_memory=12 * GB)})
        self.assertIn("Your largest task (300 photos) needs about 19 GB of memory; the most any node has is 12 GB. "
                      "Add memory (or swap), or split the task.", [v["text"] for v in too_small["verdicts"]])
        tiny = self.report({"big-node": FakeInfo(total_memory=2 * GB, available_memory=GB)})["verdicts"]
        self.assertEqual(tiny[0], {"level": "danger", "text": "Big Node has under 4 GB of memory (2.0 GB): too little "
                                                              "for even a small task."})
        low = shutil.disk_usage(".")._replace(free=50 * GB)
        with mock.patch("coreplugins.tweakui.performance.shutil.disk_usage", return_value=low), \
                mock.patch("coreplugins.tweakui.performance.memory_stats",
                           return_value={"total": 8 * GB, "free": 4 * GB, "used": 4 * GB}):
            texts = [v["text"] for v in self.report()["verdicts"]]
        self.assertIn("The server's disk has 50 GB free; WebODM recommends at least 100 GB.", texts)
        self.assertIn("The server has 8.0 GB of memory; WebODM recommends at least 16 GB.", texts)

    def test_the_memory_table_is_read_between_its_rows(self):
        from coreplugins.tweakui import performance
        self.assertEqual(performance.images_for_memory(16 * GB), 250)
        self.assertEqual(performance.images_for_memory(48 * GB), 1000)
        self.assertEqual(performance.images_for_memory(2 * GB), 0)
        self.assertIsNone(performance.images_for_memory(512 * GB))
        self.assertEqual(performance.memory_for_images(20), 4 * GB)
        self.assertEqual(performance.memory_for_images(1000), 48 * GB)
        self.assertEqual(performance.memory_for_images(6500), 320 * GB)

    def test_a_missing_or_partial_stats_json_leaves_the_steps_out(self):
        from coreplugins.tweakui import performance
        empty = {"steps": {}, "average_gsd": None, "photos_given": None, "photos_reconstructed": None,
                 "components": None, "area": None, "position_error": None}
        self.assertEqual(performance.read_stats(self.tasks[0]), empty)
        path = self.tasks[0].assets_path("odm_report")
        os.makedirs(path, exist_ok=True)
        for content in ("not json", "[]", ('{"processing_statistics": {"steps_times": "?", "area": "big"}, '
                                          '"reconstruction_statistics": [], "gps_errors": {"average_error": true}}')):
            with open(os.path.join(path, "stats.json"), "w") as f:
                f.write(content)
            self.assertEqual(performance.read_stats(self.tasks[0]), empty)

    def write_stats(self, task, **reconstruction):
        path = task.assets_path("odm_report")
        os.makedirs(path, exist_ok=True)
        stats = {"processing_statistics": {"area": 384.7},
                 "reconstruction_statistics": dict({"components": 1, "has_gcp": False, "initial_shots_count": 220,
                                                    "reconstructed_shots_count": 208}, **reconstruction),
                 "gps_errors": {"average_error": 0.0236}, "gcp_errors": {"average_error": 0.012}}
        with open(os.path.join(path, "stats.json"), "w") as f:
            json.dump(stats, f)

    def write_log(self, task, lines):
        os.makedirs(task.data_path(), exist_ok=True)
        with open(task.data_path("console_output.txt"), "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")

    def task_of(self, name, r=None):
        return next(t for t in (r or self.report())["tasks"] if t["name"] == name)

    def test_failed_and_canceled_tasks_are_listed_with_their_error_but_left_out_of_the_trend(self):
        from nodeodm import status_codes
        failed = Task.objects.create(project=self.project, name="Failed", status=status_codes.FAILED, images_count=100,
                                     processing_time=600000, last_error="Process exited with code 137")
        canceled = Task.objects.create(project=self.project, name="Canceled", status=status_codes.CANCELED,
                                       images_count=100, processing_time=1000, last_error="left over")
        for t in (failed, canceled):
            self.addCleanup(shutil.rmtree, t.task_path(), True)
        r = self.report()
        self.assertEqual([t["name"] for t in r["tasks"]], ["Canceled", "Failed", "Untimed", "T3", "T2", "T1", "T0"])
        f, c = r["tasks"][1], r["tasks"][0]
        self.assertEqual((f["status"], f["error"], f["seconds"], f["seconds_per_image"]),
                         ("failed", "Process exited with code 137", 600.0, None))
        self.assertEqual((c["status"], c["error"]), ("canceled", None))
        self.assertEqual(r["tasks"][3]["status"], "completed")
        trend = r["trend"]
        self.assertEqual((trend["recent"], trend["earlier"]), (4.0, 2.0))

    def test_the_photos_placed_area_and_position_error_come_from_stats_json(self):
        self.write_stats(self.tasks[0])
        t0 = self.task_of("T0")
        self.assertEqual((t0["photos_given"], t0["photos_reconstructed"], t0["area"], t0["reconstructions"],
                          t0["position_error"], t0["gpu"]),
                         (220, 208, 384.7, 1, {"kind": "gps", "meters": 0.0236}, None))
        self.assertEqual(t0["notes"], [{"key": "left_out", "level": "warning", "line": "",
                                        "text": "12 of 220 photos couldn't be placed in the reconstruction and were left "
                                                "out (too little overlap, or too few features)."}])
        self.write_stats(self.tasks[0], has_gcp=True, reconstructed_shots_count=220)
        t0 = self.task_of("T0")
        self.assertEqual((t0["position_error"], t0["notes"]), ({"kind": "gcp", "meters": 0.012}, []))
        # A task without a report or a log has none of them
        t1 = self.task_of("T1")
        self.assertEqual((t1["photos_given"], t1["area"], t1["reconstructions"], t1["position_error"], t1["notes"],
                          t1["other"]), (None, None, None, None, [], []))

    def test_the_photos_left_out_are_named_with_the_logs_reason_from_the_task_folder_and_the_reports_shots(self):
        from coreplugins.tweakui import performance
        task = self.tasks[0]
        self.write_stats(task, initial_shots_count=5, reconstructed_shots_count=2)
        os.makedirs(task.task_path(), exist_ok=True)
        for name in ("DJI_0001.JPG", "DJI_0002.JPG", "DJI_0003.jpg", "DJI_0004.JPG", "DJI_0005.tif", "gcp_list.txt",
                     "geo.txt", "align.tif", "align.laz"):
            open(task.task_path(name), "w").close()
        shots = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"filename": n}}
                                                           for n in ("DJI_0001.JPG", "DJI_0004.JPG")]}
        with open(task.assets_path("odm_report", "shots.geojson"), "w") as f:
            json.dump(shots, f)
        self.write_log(task, ["[WARNING] No features found in image DJI_0002.JPG",
                              "[WARNING] GPS position not available for DJI_0003.jpg"])
        note = next(n for n in self.task_of("T0")["notes"] if n["key"] == "left_out")
        self.assertTrue(note["text"].startswith("3 of 5 photos"))
        self.assertEqual(note["photos"], [{"name": "DJI_0002.JPG", "reason": "no_features"},
                                          {"name": "DJI_0003.jpg", "reason": "no_gps"},
                                          {"name": "DJI_0005.tif", "reason": None}])
        self.assertEqual(note["more"], 0)
        with mock.patch("coreplugins.tweakui.performance.LEFT_MAX", 2):
            note = next(n for n in self.task_of("T0")["notes"] if n["key"] == "left_out")
        self.assertEqual(([p["name"] for p in note["photos"]], note["more"]), (["DJI_0002.JPG", "DJI_0003.jpg"], 1))
        # A report without readable shots: the note without names
        with open(task.assets_path("odm_report", "shots.geojson"), "w") as f:
            f.write("not json")
        note = next(n for n in self.task_of("T0")["notes"] if n["key"] == "left_out")
        self.assertNotIn("photos", note)
        self.assertIsNone(performance.placed_photos(self.tasks[1]))

    def left_out_task(self):
        """T0 with five photos, of which its report places two: DJI_0002.JPG, DJI_0003.jpg and DJI_0005.tif are left
        out; a node copy (uuid) on the big node"""
        task = self.tasks[0]
        Task.objects.filter(pk=task.pk).update(uuid="node-copy", images_count=5)
        task.refresh_from_db()
        self.write_stats(task, initial_shots_count=5, reconstructed_shots_count=2)
        os.makedirs(task.task_path(), exist_ok=True)
        for name in ("DJI_0001.JPG", "DJI_0002.JPG", "DJI_0003.jpg", "DJI_0004.JPG", "DJI_0005.tif", "gcp_list.txt"):
            open(task.task_path(name), "w").close()
        shots = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"filename": n}}
                                                           for n in ("DJI_0001.JPG", "DJI_0004.JPG")]}
        with open(task.assets_path("odm_report", "shots.geojson"), "w") as f:
            json.dump(shots, f)
        return task

    def remove_photos(self, task, names, client=None):
        return (client or self.client).post("/api/plugins/tweakui/performance/%s/%s/remove-photos" % (task.project_id, task.id),
                                            json.dumps({"names": names}), content_type="application/json")

    def test_remove_photos_deletes_the_named_photos_left_out_and_drops_the_nodes_copy(self):
        from nodeodm import status_codes
        task = self.left_out_task()
        with mock.patch("nodeodm.models.ProcessingNode.remove_task", autospec=True) as remove_task:
            res = self.remove_photos(task, ["DJI_0002.JPG", "DJI_0005.tif"])
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"removed": ["DJI_0002.JPG", "DJI_0005.tif"], "failed": [], "images": 4})
        self.assertEqual(sorted(task.scan_images()), ["DJI_0001.JPG", "DJI_0003.jpg", "DJI_0004.JPG", "gcp_list.txt"])
        remove_task.assert_called_once_with(self.node, "node-copy")
        task.refresh_from_db()
        self.assertEqual((task.uuid, task.images_count, task.status), ("", 4, status_codes.COMPLETED))
        # The list now names only the one left
        note = next(n for n in self.task_of("T0")["notes"] if n["key"] == "left_out")
        self.assertEqual([p["name"] for p in note["photos"]], ["DJI_0003.jpg"])

    def test_remove_photos_leaves_the_nodes_copy_a_duplicate_still_points_to(self):
        task = self.left_out_task()
        copy = task.duplicate()
        try:
            with mock.patch("nodeodm.models.ProcessingNode.remove_task", autospec=True) as remove_task:
                res = self.remove_photos(copy, ["DJI_0002.JPG"])
            self.assertEqual(res.json()["removed"], ["DJI_0002.JPG"])
            remove_task.assert_not_called()
            copy.refresh_from_db()
            task.refresh_from_db()
            self.assertEqual((copy.uuid, task.uuid), ("", "node-copy"))
            # The duplicate's folder is hard links: the original keeps its photo
            self.assertIn("DJI_0002.JPG", task.scan_images())
            self.assertNotIn("DJI_0002.JPG", copy.scan_images())
        finally:
            shutil.rmtree(copy.task_path(), ignore_errors=True)

    def test_remove_photos_goes_on_when_the_node_cant_be_reached(self):
        from pyodx import exceptions as odx_exceptions
        task = self.left_out_task()
        with mock.patch("nodeodm.models.ProcessingNode.remove_task", autospec=True,
                        side_effect=odx_exceptions.NodeConnectionError("refused")):
            res = self.remove_photos(task, ["DJI_0003.jpg"])
        self.assertEqual(res.json()["removed"], ["DJI_0003.jpg"])
        task.refresh_from_db()
        self.assertEqual(task.uuid, "")

    def test_remove_photos_takes_only_photos_the_report_left_out_of_a_completed_idle_task(self):
        from nodeodm import status_codes
        from app import pending_actions
        task = self.left_out_task()
        with mock.patch("nodeodm.models.ProcessingNode.remove_task", autospec=True) as remove_task:
            for names in (["DJI_0001.JPG"], ["gcp_list.txt"], ["../../../etc/passwd"], ["DJI_0002.JPG", "nope.jpg"], [], "DJI_0002.JPG", [3]):
                self.assertEqual(self.remove_photos(task, names).status_code, 400, names)
            Task.objects.filter(pk=task.pk).update(pending_action=pending_actions.RESTART)
            self.assertEqual(self.remove_photos(task, ["DJI_0002.JPG"]).status_code, 409)
            Task.objects.filter(pk=task.pk).update(pending_action=None, status=status_codes.RUNNING)
            self.assertEqual(self.remove_photos(task, ["DJI_0002.JPG"]).status_code, 409)
        remove_task.assert_not_called()
        self.assertEqual(len(task.scan_images()), 6)
        task.refresh_from_db()
        self.assertEqual(task.uuid, "node-copy")

    def test_remove_photos_is_for_those_who_may_change_the_project(self):
        from guardian.shortcuts import assign_perm
        task = self.left_out_task()
        other = self.login("testuser2")
        self.patch({"performance_view": True}, client=other)
        self.assertEqual(self.remove_photos(task, ["DJI_0002.JPG"], client=other).status_code, 404)
        assign_perm("view_project", User.objects.get(username="testuser2"), self.project)
        self.assertEqual(self.remove_photos(task, ["DJI_0002.JPG"], client=other).status_code, 403)
        self.assertEqual(self.remove_photos(task, ["DJI_0002.JPG"], client=Client()).status_code, 403)
        strict = Client(enforce_csrf_checks=True)
        strict.login(username="testuser", password="test1234")
        self.assertEqual(self.remove_photos(task, ["DJI_0002.JPG"], client=strict).status_code, 403)
        self.assertEqual(len(task.scan_images()), 6)

    def test_the_log_gives_notes_for_known_messages_and_lists_the_others_once_each(self):
        self.write_stats(self.tasks[0], reconstructed_shots_count=220)
        self.write_log(self.tasks[0], [
            "[INFO] No nvidia-smi detected",
            "[WARNING] No features found in image DJI_0001.JPG",
            "[WARNING] No features found in image DJI_0002.JPG",
            ("[WARNING] Multiple reconstructions detected (2), this might be an indicator that some areas did not have "
            "sufficient overlap"),
            ("[WARNING] Multiple reconstructions detected (3), this might be an indicator that some areas did not have "
            "sufficient overlap"),
            "[WARNING] CPLE_AppDefined in RowsPerStrip not defined ... assuming value 1",
            "[WARNING] Shots and/or GCPs are aligned on a single-line. Using vertical prior",
            "[WARNING] Shots and/or GCPs are aligned on a single-line. Using vertical prior",
            "[WARNING] GCP-7 was not used (observations: 1)",
            "[WARNING] GPS position not available for DJI_0003.JPG",
            "[ERROR] Whoops! You ran out of memory! Add more RAM to your computer",
            "[ERROR] Something else went wrong",
        ])
        t0 = self.task_of("T0")
        self.assertEqual((t0["gpu"], t0["reconstructions"]), (False, 3))
        self.assertEqual([(n["key"], n["level"]) for n in t0["notes"]],
                         [("out_of_memory", "danger"), ("no_features", "warning"), ("reconstructions", "warning"),
                          ("gcp_unused", "warning"), ("no_gps", "warning")])
        notes = {n["key"]: n for n in t0["notes"]}
        self.assertEqual(notes["no_features"]["text"], "No features were found in 2 photos (blurred, too dark, or of "
                                                        "water, snow or sand), so they were left out.")
        self.assertEqual(notes["no_features"]["line"], "[WARNING] No features found in image DJI_0001.JPG")
        self.assertIn("3 separate reconstructions", notes["reconstructions"]["text"])
        self.assertEqual(notes["gcp_unused"]["text"], "Ground control points not used, too few photos mark them: GCP-7.")
        self.assertEqual(notes["no_gps"]["text"], "1 photos have no GPS position.")
        self.assertEqual(t0["other"], [
            {"text": "[WARNING] Shots and/or GCPs are aligned on a single-line. Using vertical prior", "count": 2},
            {"text": "[ERROR] Something else went wrong", "count": 1}])
        self.assertEqual(t0["more"], 0)

    def test_the_log_says_whether_the_gpu_was_used(self):
        from coreplugins.tweakui import task_log
        scan = task_log.scan
        self.assertTrue(scan(["[INFO] nvidia-smi detected"])["gpu"])
        self.assertFalse(scan(["[INFO] Disabling GPU features (--no-gpu is set)"])["gpu"])
        self.assertTrue(scan(['[INFO] running "DensifyPointCloud" -v 0 --cuda-device -1'])["gpu"])
        self.assertFalse(scan(['[INFO] running "DensifyPointCloud" -v 0 --cuda-device -2'])["gpu"])
        self.assertFalse(scan(["[INFO] No nvidia-smi detected", "--cuda-device -1"])["gpu"])
        self.assertIsNone(scan([])["gpu"])
        failed = task_log.describe(scan(["[INFO] nvidia-smi detected", ("[WARNING] OpenMVS failed with GPU, is your "
                                         "graphics card driver up to date? Falling back to CPU.")]))
        self.assertEqual((failed["gpu"], [n["key"] for n in failed["notes"]]), (True, ["gpu_failed"]))

    def test_a_huge_log_is_read_at_its_start_and_end_and_other_messages_are_capped(self):
        from coreplugins.tweakui import task_log
        lines = ["[INFO] nvidia-smi detected", "[WARNING] Multiple reconstructions detected (4)"] + \
                ["[INFO] filler line %d" % i for i in range(2000)] + ["[ERROR] Whoops! You ran out of memory!"]
        self.write_log(self.tasks[0], lines)
        with mock.patch.object(task_log, "LOG_WHOLE", 1000), mock.patch.object(task_log, "LOG_PART", 200):
            r = task_log.read(self.tasks[0])
        self.assertEqual((r["gpu"], r["reconstructions"]), (True, 4))
        self.assertEqual([n["key"] for n in r["notes"]], ["out_of_memory", "reconstructions"])
        many = task_log.scan(["[WARNING] message %d" % i for i in range(task_log.OTHER_MAX + 5)] + ["[WARNING] " + "x" * 400])
        self.assertEqual((len(many["other"]), many["more"]), (task_log.OTHER_MAX, 6))
        self.assertEqual(len(task_log.scan(["[WARNING] " + "x" * 400])["other"][0]["text"]), task_log.LINE_MAX)

    def test_a_log_is_read_again_only_when_it_changes(self):
        from coreplugins.tweakui import task_log
        self.write_log(self.tasks[0], ["[WARNING] first"])
        self.assertEqual(task_log.read(self.tasks[0])["other"], [{"text": "[WARNING] first", "count": 1}])
        with mock.patch.object(task_log, "scan", wraps=task_log.scan) as scan:
            task_log.read(self.tasks[0])
            scan.assert_not_called()
            self.write_log(self.tasks[0], ["[WARNING] first", "[WARNING] second is longer"])
            self.assertEqual(len(task_log.read(self.tasks[0])["other"]), 2)
            scan.assert_called_once()
        self.assertEqual(task_log.read(Task(project=self.project))["notes"], [])

    def live(self, query="", infos=None):
        """The live figures, each node answering as in report()"""
        infos = {"big-node": FakeInfo(available_memory=40 * GB)} if infos is None else infos

        def api_client(node, timeout=30):
            client = mock.Mock()
            if node.hostname in infos:
                client.info.return_value = infos[node.hostname]
            else:
                client.info.side_effect = OSError("refused")
            return client

        with mock.patch("nodeodm.models.ProcessingNode.api_client", autospec=True, side_effect=api_client):
            res = self.client.get("/api/plugins/tweakui/performance/live" + query)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        return res.json()

    def test_the_live_figures_are_the_servers_cpu_counters_and_memory_and_the_nodes_memory(self):
        sample = {"total": [300, 1000], "cores": 2, "load": [1.5, 1.0, 0.5]}
        with mock.patch("coreplugins.tweakui.performance.cpu_entry", return_value=sample), \
                mock.patch("coreplugins.tweakui.performance.memory_stats",
                           return_value={"total": 32 * GB, "free": 8 * GB, "used": 24 * GB}):
            r = self.live()
        self.assertEqual(r["cpu"], sample)
        self.assertEqual(r["memory"], {"total": 32 * GB, "free": 8 * GB, "used": 24 * GB})
        self.assertEqual(r["nodes"], [{"id": self.node.id, "online": True, "total_memory": 64 * GB, "available_memory": 40 * GB},
                                      {"id": self.small.id, "online": False, "total_memory": None, "available_memory": None}])
        self.assertNotIn("disk", r)
        self.assertIn("disk_io", r)
        self.assertEqual(set(self.live("?disk=1")["disk"]), {"total", "used", "free"})
        self.assertIn("cpu", self.report()["server"])
        self.assertIn("disk_io", self.report()["server"])

    def test_linux_cpu_counters_are_proc_stats_total_with_idle_and_iowait_as_not_busy_and_the_number_of_cores(self):
        from coreplugins.tweakui import performance
        with tempfile.NamedTemporaryFile("w", suffix="-proc-stat", delete=False) as f:
            path = f.name
            f.write("cpu  100 10 50 800 40 0 0 0 7 0\ncpu0 60 5 25 400 10 0 0 0 0 0\ncpu1 40 5 25 400 30 0 0 0 0 0\n"
                    "intr 1 2 3\nctxt 99\ncpu9 1 1 1 1 1 1 1 1\n")
        try:
            self.assertEqual(performance.proc_stat_times(path), [160, 1000])
        finally:
            os.remove(path)
        with mock.patch("coreplugins.tweakui.performance.proc_stat_times", return_value=[1, 2]), \
                mock.patch("coreplugins.tweakui.performance.sys.platform", "linux"), \
                mock.patch("coreplugins.tweakui.performance.os.cpu_count", return_value=128), \
                mock.patch("coreplugins.tweakui.performance.os.getloadavg", return_value=(1.234, 0.5, 0.25)):
            self.assertEqual(performance.cpu_entry(), {"total": [1, 2], "cores": 128, "load": [1.23, 0.5, 0.25]})
        with mock.patch("coreplugins.tweakui.performance.proc_stat_times", side_effect=OSError("no /proc")):
            self.assertIsNone(performance.cpu_entry())

    def test_windows_cpu_counters_come_from_get_system_times_with_no_load_average(self):
        import ctypes
        from coreplugins.tweakui import performance

        def get_system_times(idle, kernel, user):
            # FILETIMEs, as 100 ns: idle 600, kernel 800 (idle included), user 400
            for ref, value in ((idle, 600), (kernel, 800), (user, 400)):
                ref._obj.low, ref._obj.high = value, 0
            return 1

        windll = mock.Mock()
        windll.kernel32.GetSystemTimes.side_effect = get_system_times
        with mock.patch.object(ctypes, "windll", windll, create=True), \
                mock.patch("coreplugins.tweakui.performance.os.cpu_count", return_value=4), \
                mock.patch("coreplugins.tweakui.performance.sys.platform", "win32"), \
                mock.patch("coreplugins.tweakui.performance.os.getloadavg", side_effect=AttributeError, create=True):
            self.assertEqual(performance.cpu_entry(), {"total": [600, 1200], "cores": 4, "load": None})
        windll.kernel32.GetSystemTimes.side_effect = lambda *a: 0
        with mock.patch.object(ctypes, "windll", windll, create=True), \
                mock.patch("coreplugins.tweakui.performance.sys.platform", "win32"):
            self.assertIsNone(performance.cpu_entry())

    def write_process(self, proc, pid, name, cpu_ticks, start, rss_pages):
        """A process in a fake /proc: its stat line (utime split over utime and stime)"""
        os.makedirs(os.path.join(proc, str(pid)), exist_ok=True)
        fields = ["S"] + ["0"] * 10 + [str(cpu_ticks - cpu_ticks // 4), str(cpu_ticks // 4)] + ["0"] * 6 + \
            [str(start), "0", str(rss_pages), "0"]
        with open(os.path.join(proc, str(pid), "stat"), "w") as f:
            f.write("%d (%s) %s\n" % (pid, name, " ".join(fields)))

    def test_process_view_takes_cpu_from_two_readings_of_proc_and_doesnt_take_a_reused_pid_for_the_old_process(self):
        from coreplugins.tweakui import performance
        proc = tempfile.mkdtemp(suffix="-proc")
        sysconf = {"SC_CLK_TCK": 100, "SC_PAGE_SIZE": 4096}
        try:
            self.write_process(proc, 10, "web (odd) name", 100, 5, 1000)
            self.write_process(proc, 11, "busy", 50, 6, 10)
            self.write_process(proc, 12, "gone", 10, 7, 500)
            os.makedirs(os.path.join(proc, "13"))  # ended while it was read: no stat
            os.makedirs(os.path.join(proc, "self"))

            def details(pid):
                return ("cmd %d" % pid, "u%d" % pid)

            with mock.patch("coreplugins.tweakui.performance.os.sysconf", side_effect=sysconf.get), \
                    mock.patch.dict(performance._process_last, {"at": None, "times": {}}):
                first = performance.process_tops(performance.linux_processes(proc), details, now=1000)
                # Not yet: CPU needs an earlier reading; memory largest first
                self.assertIsNone(first["cpu"])
                self.assertEqual([(p["pid"], p["rss"]) for p in first["memory"]], [(10, 4096000), (12, 2048000), (11, 40960)])
                self.assertEqual(first["memory"][0], {"pid": 10, "name": "web (odd) name", "command": "cmd 10", "user": "u10",
                                                      "cpu": None, "rss": 4096000})
                # Two seconds later: 10 used 2 s of CPU (100% of a core), 11 is a new process with the same pid, 12 ended
                self.write_process(proc, 10, "web (odd) name", 300, 5, 1000)
                self.write_process(proc, 11, "busy", 60, 99, 10)
                shutil.rmtree(os.path.join(proc, "12"))
                self.write_process(proc, 14, "new", 20, 100, 1)
                second = performance.process_tops(performance.linux_processes(proc), details, now=1002)
                self.assertEqual([(p["pid"], p["cpu"]) for p in second["cpu"]], [(10, 100.0)])
                self.assertEqual([(p["pid"], p["cpu"]) for p in second["memory"]], [(10, 100.0), (11, None), (14, None)])
                # A reading older than PROCESS_KEEP isn't compared with
                late = performance.process_tops(performance.linux_processes(proc), details, now=1002 + performance.PROCESS_KEEP + 1)
                self.assertIsNone(late["cpu"])
                # At most PROCESS_TOP in each, the details read only for those shown
                for pid in range(20, 32):
                    self.write_process(proc, pid, "many", pid, pid, pid)
                performance.process_tops(performance.linux_processes(proc), details, now=1070)
                asked = []
                many = performance.process_tops(performance.linux_processes(proc), lambda pid: asked.append(pid) or ("", ""),
                                                now=1072)
                self.assertEqual(len(many["memory"]), performance.PROCESS_TOP)
                self.assertEqual(len(many["cpu"]), performance.PROCESS_TOP)
                self.assertEqual(len(asked), len(set(asked)))
                self.assertLessEqual(len(asked), 2 * performance.PROCESS_TOP)
        finally:
            shutil.rmtree(proc)

    def write(self, folder, name, text):
        path = os.path.join(folder, name)
        with open(path, "w") as f:
            f.write(text)
        return path

    def test_the_server_s_cpu_is_read_from_cpuinfo_with_its_cores_threads_sockets_and_maximum_clock(self):
        from coreplugins.tweakui import performance
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder)
        blocks = []
        for n, (socket, core) in enumerate([(0, 0), (0, 0), (0, 1), (0, 1), (1, 0), (1, 0), (1, 1), (1, 1)]):
            blocks.append("processor\t: %d\nmodel name\t: Intel(R) Xeon(R) Gold\ncpu MHz\t\t: 1200.000\n"
                          "physical id\t: %d\ncore id\t\t: %d\n" % (n, socket, core))
        cpuinfo = self.write(folder, "cpuinfo", "\n".join(blocks))
        freq = self.write(folder, "max_freq", "3700000\n")
        self.assertEqual(performance.linux_cpu(cpuinfo, freq),
                         {"model": "Intel(R) Xeon(R) Gold", "cores": 4, "threads": 8, "sockets": 2, "mhz": 3700,
                          "speed": "max"})
        # Without cpufreq (WSL, a VM): the clock cpuinfo reports
        cpu = performance.linux_cpu(cpuinfo, os.path.join(folder, "none"))
        self.assertEqual((cpu["mhz"], cpu["speed"]), (1200, "reported"))
        self.assertIsNone(performance.linux_cpu(os.path.join(folder, "none")))

    def test_a_cpu_without_core_ids_counts_its_threads_and_one_socket(self):
        from coreplugins.tweakui import performance
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder)
        cpuinfo = self.write(folder, "cpuinfo", "processor\t: 0\nHardware\t: BCM2835\n\nprocessor\t: 1\n")
        cpu = performance.linux_cpu(cpuinfo, os.path.join(folder, "none"))
        self.assertEqual((cpu["model"], cpu["cores"], cpu["threads"], cpu["sockets"], cpu["mhz"], cpu["speed"]),
                         ("BCM2835", None, 2, 1, None, None))

    def test_the_server_s_os_in_docker_is_the_machine_s_kernel_with_where_it_runs_and_the_container_s_system(self):
        from coreplugins.tweakui import performance
        self.assertEqual(performance.linux_os("6.18.33.2-microsoft-standard-WSL2", "Ubuntu 24.04.5 LTS", True),
                         {"name": "Linux 6.18.33.2 (WSL2 on Windows)", "detail": "Docker: Ubuntu 24.04.5 LTS",
                          "kernel": "6.18.33.2-microsoft-standard-WSL2"})
        self.assertEqual(performance.linux_os("6.10.14-linuxkit", "Ubuntu 22.04.5 LTS", True)["name"],
                         "Linux 6.10.14 (Docker Desktop)")
        # A Linux host's kernel says nothing of its system: no guess
        self.assertEqual(performance.linux_os("6.8.0-45-generic", "Ubuntu 24.04.5 LTS", True)["name"], "Linux 6.8.0")
        # Natively: the system, then its kernel
        self.assertEqual(performance.linux_os("6.8.0-45-generic", "Debian GNU/Linux 12 (bookworm)", False),
                         {"name": "Debian GNU/Linux 12 (bookworm)", "detail": "Linux 6.8.0",
                          "kernel": "6.8.0-45-generic"})

    def test_windows_is_11_from_build_22000_on_with_its_release_and_build(self):
        from coreplugins.tweakui import performance
        self.assertEqual(performance.windows_os("10.0.26200", "25H2"),
                         {"name": "Windows 11", "detail": "25H2, build 26200", "kernel": "10.0.26200"})
        self.assertEqual(performance.windows_os("10.0.19045", None)["name"], "Windows 10")
        self.assertEqual(performance.windows_os("", None), {"name": "Windows", "detail": None, "kernel": ""})

    def test_the_distribution_is_read_from_os_release(self):
        from coreplugins.tweakui import performance
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder)
        path = self.write(folder, "os-release", 'NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 24.04.5 LTS"\nID=ubuntu\n')
        self.assertEqual(performance.os_release(path), "Ubuntu 24.04.5 LTS")
        self.assertIsNone(performance.os_release(os.path.join(folder, "none")))

    def test_the_report_has_the_server_s_os_and_cpu(self):
        system = self.report()["server"]["system"]
        self.assertTrue(system["os"]["name"])
        self.assertTrue(system["cpu"]["threads"])
        self.assertIn("architecture", system["cpu"])

    def test_process_view_reads_a_linux_process_s_command_line_and_user_and_whether_the_server_is_in_a_container(self):
        from coreplugins.tweakui import performance
        proc = tempfile.mkdtemp(suffix="-proc")
        try:
            os.makedirs(os.path.join(proc, "5"))
            with open(os.path.join(proc, "5", "cmdline"), "wb") as f:
                f.write(b"python3\0manage.py\0runserver\0\xff\0")
            with open(os.path.join(proc, "5", "status"), "w") as f:
                f.write("Name:\tpython3\nUid:\t0\t0\t0\t0\n")
            self.assertEqual(performance.linux_details(5, proc), ("python3 manage.py runserver �", "root"))
            with open(os.path.join(proc, "5", "status"), "w") as f:
                f.write("Uid:\t4242424\t0\t0\t0\n")
            self.assertEqual(performance.linux_details(5, proc)[1], "4242424")
            self.assertEqual(performance.linux_details(6, proc), ("", ""))
            marker, cgroup = os.path.join(proc, "dockerenv"), os.path.join(proc, "cgroup")
            self.assertFalse(performance.in_container(marker, cgroup))
            with open(cgroup, "w") as f:
                f.write("0::/\n")
            self.assertFalse(performance.in_container(marker, cgroup))
            with open(cgroup, "w") as f:
                f.write("0::/system.slice/docker-0123.scope\n")
            self.assertTrue(performance.in_container(marker, cgroup))
            os.remove(cgroup)
            open(marker, "w").close()
            self.assertTrue(performance.in_container(marker, cgroup))
            with mock.patch("coreplugins.tweakui.performance.sys.platform", "win32"):
                self.assertFalse(performance.in_container(marker, cgroup))
        finally:
            shutil.rmtree(proc)

    def test_process_view_is_listed_on_windows_through_its_own_reader_and_none_where_processes_can_t_be_read(self):
        from coreplugins.tweakui import performance
        reading = [{"key": (4, 1), "pid": 4, "name": "odx.exe", "cpu_seconds": 1.0, "rss": 10}]
        with mock.patch("coreplugins.tweakui.performance.sys.platform", "win32"), \
                mock.patch("coreplugins.tweakui.performance.windows_processes", return_value=reading), \
                mock.patch("coreplugins.tweakui.performance.windows_details", return_value=("odx.exe run", "PC\\me")), \
                mock.patch.dict(performance._process_last, {"at": None, "times": {}}):
            entry = performance.processes_entry()
        self.assertEqual(entry, {"cpu": None, "container": False, "memory": [
            {"pid": 4, "name": "odx.exe", "command": "odx.exe run", "user": "PC\\me", "cpu": None, "rss": 10}]})
        with mock.patch("coreplugins.tweakui.performance.linux_processes", side_effect=OSError("no /proc")), \
                mock.patch("coreplugins.tweakui.performance.sys.platform", "linux"):
            self.assertIsNone(performance.processes_entry())

    def test_only_a_superuser_gets_process_view_s_processes_with_the_live_figures(self):
        sample = {"cpu": None, "memory": [], "container": True}
        with mock.patch("coreplugins.tweakui.performance.processes_entry", return_value=sample) as entry:
            self.assertNotIn("processes", self.live("?processes=1"))
            admin = self.login("testsuperuser")
            self.patch({"performance_view": True}, client=admin)
            self.client = admin
            self.assertNotIn("processes", self.live())
            self.assertEqual(self.live("?disk=1&processes=1")["processes"], sample)
        entry.assert_called_once()

    def test_linux_disk_counters_are_each_mounted_disk_named_by_its_mount_points_with_the_tasks_drive_first(self):
        from coreplugins.tweakui import performance
        mounts = ("1650 1075 0:147 / / rw,relatime - overlay overlay rw,lowerdir=/x\n"
                  "1652 1650 0:179 / /proc rw - proc proc rw\n"
                  "1659 1650 8:48 /home/me/WebODM /webodm rw,relatime - ext4 /dev/sdd rw\n"
                  "1663 1659 8:64 /data/volumes/venv /webodm/venv rw,relatime master:30 - ext4 /dev/sde rw\n"
                  "1664 1659 8:64 /data/volumes/media /webodm/app/media rw,relatime master:30 - ext4 /dev/sde rw\n"
                  "1670 1650 8:48 /etc/hosts /etc/hosts rw - ext4 /dev/sdd rw\n"
                  "1671 1650 0:52 /@data /my\\040data rw - btrfs /dev/nvme0n1p2 rw\n"
                  "1672 1650 7:1 / /snap rw - squashfs /dev/loop1 ro\n")
        stats = ("   8      48 sdd 4727000 1014427 597857972 11271074 2095810 4606654 164001024 22629203 0 4695980 34711366 0 0 0 0\n"
                 "   8      64 sde 100 5 800 40 200 9 1600 60 0 90 100 0 0 0 0\n"
                 " 259       2 nvme0n1p2 1 0 2 3 4 0 8 9 0 10 11\n"
                 "   8      80 sdf 1 0 2 3 4 0 8 9 0 10 11\n")
        paths = []
        for text in (mounts, stats):
            with tempfile.NamedTemporaryFile("w", delete=False) as f:
                f.write(text)
                paths.append(f.name)
        defaults = (performance.mount_devices.__defaults__, performance.diskstats.__defaults__)
        try:
            performance.mount_devices.__defaults__, performance.diskstats.__defaults__ = (paths[0],), (paths[1],)
            with self.settings(MEDIA_ROOT="/webodm/app/media/"), \
                    mock.patch("coreplugins.tweakui.performance.sys.platform", "linux"), \
                    mock.patch("coreplugins.tweakui.performance.os.path.realpath", side_effect=lambda p: p.rstrip("/")), \
                    mock.patch("coreplugins.tweakui.performance.time.monotonic", return_value=12.3456):
                io = performance.disk_io_entry()
        finally:
            performance.mount_devices.__defaults__, performance.diskstats.__defaults__ = defaults
            for path in paths:
                os.remove(path)
        self.assertEqual(io["time"], 12.346)
        self.assertEqual([(d["name"], d["mounts"], d["tasks"]) for d in io["drives"]], [
            ("sde", ["/webodm/app/media", "/webodm/venv"], True), ("nvme0n1p2", ["/my data"], False),
            ("sdd", ["/webodm"], False)])
        self.assertEqual(io["drives"][0], {"name": "sde", "mounts": ["/webodm/app/media", "/webodm/venv"], "tasks": True,
                                           "reads": 100, "writes": 200, "read_bytes": 800 * 512, "write_bytes": 1600 * 512,
                                           "read_ms": 40, "write_ms": 60, "busy_ms": 90})
        with mock.patch("coreplugins.tweakui.performance.sys.platform", "linux"), \
                mock.patch("coreplugins.tweakui.performance.diskstats", side_effect=OSError("no /proc")):
            self.assertIsNone(performance.disk_io_entry())

    def test_windows_disk_counters_are_each_local_drive_letter_with_idle_time_in_place_of_busy_time(self):
        import ctypes
        from coreplugins.tweakui import performance

        def device_io_control(handle, code, _in, _in_size, out, out_size, size, _overlapped):
            self.assertEqual(code, 0x70020)
            if handle == 5:
                return 0
            perf = out._obj
            perf.BytesRead, perf.BytesWritten, perf.ReadCount, perf.WriteCount = 4096, 8192, 1, 2
            perf.ReadTime, perf.WriteTime, perf.IdleTime = 30000, 50000, 10 ** 9
            return 1

        windll = mock.Mock()
        k = windll.kernel32
        # A: removable, C: and D: fixed (D: won't say), E: not there
        k.GetLogicalDrives.return_value = 0b1101
        k.GetDriveTypeW.side_effect = lambda root: 2 if root == "A:\\" else 3
        k.CreateFileW.side_effect = lambda path, *a: {"\\\\.\\C:": 4, "\\\\.\\D:": 5}[path]
        k.DeviceIoControl.side_effect = device_io_control
        with mock.patch.object(ctypes, "windll", windll, create=True), \
                mock.patch("coreplugins.tweakui.performance.sys.platform", "win32"), \
                mock.patch("coreplugins.tweakui.performance.os.path.realpath", return_value="c:\\WebODM\\media"), \
                mock.patch("coreplugins.tweakui.performance.os.path.splitdrive", return_value=("c:", "\\WebODM\\media")):
            io = performance.disk_io_entry()
        self.assertEqual(io["drives"], [{"name": "C:", "mounts": ["C:"], "reads": 1, "writes": 2, "read_bytes": 4096,
                                         "write_bytes": 8192, "read_ms": 3, "write_ms": 5, "idle_ms": 100000, "tasks": True}])
        self.assertEqual(k.CloseHandle.call_count, 2)

    def test_refresh_every_is_a_part_of_show_performance_view_from_1_to_10_seconds(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        section = page[page.index('<section id="tweakui-diagnostic"'):]
        section = section[:section.index("</section>")]
        self.assertLess(section.index('data-setting="performance_view"'), section.index('data-setting="performance_refresh"'))
        self.assertIn('Refresh Every <span class="tweakui-default text-muted">(Default: 3 s)</span>', section)
        self.assertIn('data-slider-of="performance_refresh" min="1" max="10" step="1" value="3"', section)
        self.assertEqual(self.patch({"performance_refresh": 7}).json()["performance_refresh"], 7)
        for value in (0, 11, 2.5, "3"):
            self.assertEqual(self.patch({"performance_refresh": value}).status_code, 400)
        on = self.client.get("/plugins/tweakui/performance/").content.decode()
        self.assertIn('Refresh Every <span class="tweakui-default text-muted">(Default: 3 s)</span>', on)
        self.assertIn('id="tweakui-performance-refresh" class="form-control input-sm theme-border" min="1" max="10" step="1" value="7"', on)

    def test_history_length_is_a_part_of_show_performance_view_from_1_to_30_minutes_also_on_the_page(self):
        page = self.client.get("/plugins/tweakui/").content.decode()
        section = page[page.index('<section id="tweakui-diagnostic"'):]
        section = section[:section.index("</section>")]
        self.assertLess(section.index('data-setting="performance_refresh"'), section.index('data-setting="performance_history"'))
        self.assertIn('History Length <span class="tweakui-default text-muted">(Default: 5 min)</span>', section)
        self.assertEqual(self.patch({"performance_history": 30}).json()["performance_history"], 30)
        for value in (0, 31, 1.5):
            self.assertEqual(self.patch({"performance_history": value}).status_code, 400)
        self.patch({"performance_view": True})
        on = self.client.get("/plugins/tweakui/performance/").content.decode()
        self.assertIn('data-control="history"', on)
        self.assertIn('id="tweakui-performance-history" class="form-control input-sm theme-border" min="1" max="30" step="1" value="30"', on)
        self.assertLess(on.index('data-control="refresh"'), on.index('data-control="history"'))
        # The controls are beside the heading, the sliders in the gear's popover, before the nodes' and server's part
        self.assertLess(on.index('<h3>Performance</h3>'), on.index('data-act="refresh"'))
        self.assertLess(on.index('data-act="refresh"'), on.index('data-act="settings"'))
        self.assertLess(on.index('id="tweakui-performance-settings"'), on.index('data-control="refresh"'))
        self.assertLess(on.index('data-control="history"'), on.index('class="tweakui-performance-body"'))

    def test_the_page_says_where_to_turn_it_on_and_the_api_needs_a_login(self):
        self.patch({"performance_view": False})
        off = self.client.get("/plugins/tweakui/performance/")
        self.assertContains(off, 'href="/plugins/tweakui/#diagnostic"')
        self.assertNotContains(off, "performance_page.js")
        self.patch({"performance_view": True})
        on = self.client.get("/plugins/tweakui/performance/")
        self.assertContains(on, "performance_page.js")
        self.assertContains(on, 'data-api="/api/plugins/tweakui/"')
        self.assertNotContains(on, "comment %}")
        page = self.client.get("/plugins/tweakui/").content.decode()
        section = page[page.index('<section id="tweakui-diagnostic"'):]
        self.assertIn('data-setting="performance_view" checked>', section[:section.index("</section>")])
        self.assertEqual(Client().get("/plugins/tweakui/performance/").status_code, status.HTTP_302_FOUND)
        self.assertEqual(Client().get("/api/plugins/tweakui/performance").status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(Client().get("/api/plugins/tweakui/performance/live").status_code, status.HTTP_403_FORBIDDEN)



ACCESS = "/api/plugins/tweakui/access"
def tile_of(lon, lat, z):
    """The web map tile (z, x, y) at a place"""
    n = 2 ** z
    return z, int((lon + 180) / 360 * n), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)


class TestTileCache(TweakUITestCase):
    """2D Map > Tile Cache: TweakUI's tile URL answers WebODM's tile, rendered once and then kept (tile_cache.py), on
    WebODM's orthophoto fixture (about 100 m across, at 0.5 m)"""
    CENTER = (-91.99381, 46.84265)

    def setUp(self):
        super().setUp()
        self.folder = tempfile.mkdtemp()
        patcher = mock.patch.object(tile_cache, "folder", lambda *paths: os.path.join(self.folder, *paths))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = User.objects.get(username="testuser")
        self.project = Project.objects.create(owner=self.user, name="Tile Cache test")
        self.task = Task.objects.create(project=self.project, name="Ortho", available_assets=["orthophoto.tif"])
        self.raster = self.task.assets_path("odm_orthophoto", "odm_orthophoto.tif")
        os.makedirs(os.path.dirname(self.raster), exist_ok=True)
        shutil.copy(os.path.join("app", "fixtures", "orthophoto.tif"), self.raster)
        z, x, y = tile_of(*self.CENTER, 18)
        self.url = "/api/plugins/tweakui/tiles/%s/%s/orthophoto/%d/%d/%d" % (self.project.id, self.task.id, z, x, y)

    def tearDown(self):
        path = self.task.task_path()
        if os.path.isdir(path) and str(self.task.id) in path:
            shutil.rmtree(path)
        shutil.rmtree(self.folder, ignore_errors=True)
        super().tearDown()

    def kept(self):
        return [name for _root, _dirs, names in os.walk(self.folder) for name in names]

    def test_a_cache_that_cant_be_written_still_serves_the_tile(self):
        with mock.patch.object(tile_cache.os, "makedirs", side_effect=OSError(28, "No space left on device")):
            res = self.client.get(self.url, HTTP_ACCEPT="image/webp,*/*")
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:200])
        self.assertEqual(res["X-TweakUI-Cache"], "miss")
        self.assertEqual(self.kept(), [])

    def test_a_prune_that_fails_still_serves_the_tile(self):
        with mock.patch.object(tile_cache, "_written", None), \
                mock.patch.object(tile_cache, "prune", side_effect=FileNotFoundError(2, "gone")):
            res = self.client.get(self.url, HTTP_ACCEPT="image/webp,*/*")
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:200])
        self.assertEqual(len(self.kept()), 1)

    def test_a_tile_is_rendered_once_then_served_from_the_cache_and_a_304_for_its_etag(self):
        first = self.client.get(self.url + "?cache=1", HTTP_ACCEPT="image/webp,*/*")
        self.assertEqual(first.status_code, status.HTTP_200_OK, first.content[:200])
        self.assertEqual(first["X-TweakUI-Cache"], "miss")
        self.assertEqual(first["Cache-Control"], "private, no-cache")
        self.assertIn("Accept", [v.strip() for v in first["Vary"].split(",")])
        self.assertTrue(first["Content-Type"].startswith("image/"))
        self.assertEqual(len(self.kept()), 1)
        with mock.patch("app.api.tiler.Tiles.get", side_effect=AssertionError("rendered again")):
            # WebODM's cache buster changes nothing
            again = self.client.get(self.url + "?cache=2", HTTP_ACCEPT="image/webp,*/*")
            self.assertEqual(again.status_code, status.HTTP_200_OK)
            self.assertEqual(again["X-TweakUI-Cache"], "hit")
            self.assertEqual(again.content, first.content)
            self.assertEqual(again["Content-Type"], first["Content-Type"])
            self.assertEqual(again["ETag"], first["ETag"])
            unchanged = self.client.get(self.url, HTTP_ACCEPT="image/webp,*/*", HTTP_IF_NONE_MATCH=first["ETag"])
            self.assertEqual(unchanged.status_code, status.HTTP_304_NOT_MODIFIED)
            self.assertEqual(unchanged["ETag"], first["ETag"])

    def test_another_query_browser_or_raster_is_another_tile(self):
        etag = self.client.get(self.url, HTTP_ACCEPT="image/webp,*/*")["ETag"]
        rescaled = self.client.get(self.url + "?rescale=0,128", HTTP_ACCEPT="image/webp,*/*")
        self.assertEqual(rescaled["X-TweakUI-Cache"], "miss")
        self.assertNotEqual(rescaled["ETag"], etag)
        self.assertNotEqual(self.client.get(self.url, HTTP_ACCEPT="image/png,*/*")["ETag"], etag)
        # The task processed again: a new raster
        stat = os.stat(self.raster)
        os.utime(self.raster, ns=(stat.st_atime_ns, stat.st_mtime_ns + 10 ** 9))
        reprocessed = self.client.get(self.url, HTTP_ACCEPT="image/webp,*/*", HTTP_IF_NONE_MATCH=etag)
        self.assertEqual(reprocessed.status_code, status.HTTP_200_OK)
        self.assertNotEqual(reprocessed["ETag"], etag)

    def test_webodm_s_permissions_apply_to_a_kept_tile_too(self):
        self.assertEqual(self.client.get(self.url).status_code, status.HTTP_200_OK)
        User.objects.create_user(username="tileother", password="test1234")
        for client in (self.login("tileother"), Client()):
            self.assertIn(client.get(self.url).status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND))
        self.task.public = True
        self.task.save()
        self.assertEqual(Client().get(self.url)["X-TweakUI-Cache"], "hit")
        # The task under another project's number
        wrong = self.url.replace("/tiles/%s/" % self.project.id, "/tiles/%s/" % (self.project.id + 1000))
        self.assertEqual(self.client.get(wrong).status_code, status.HTTP_404_NOT_FOUND)

    def test_a_tile_webodm_doesn_t_answer_isn_t_kept(self):
        z, x, y = tile_of(self.CENTER[0] + 1, self.CENTER[1], 18)
        url = "/api/plugins/tweakui/tiles/%s/%s/orthophoto/%d/%d/%d" % (self.project.id, self.task.id, z, x, y)
        self.assertEqual(self.client.get(url).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.client.get(self.url.replace("/orthophoto/", "/dsm/")).status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.kept(), [])

    def test_a_withheld_tile_cache_answers_403_to_users_but_not_superusers(self):
        admin = self.login("testsuperuser")
        res = admin.patch(ACCESS, json.dumps({"tile_cache": False}), content_type="application/json")
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content)
        self.assertEqual(self.client.get(self.url).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(admin.get(self.url).status_code, status.HTTP_200_OK)

    def test_with_the_task_s_version_the_browser_keeps_a_tile_for_good_and_a_stale_one_is_checked(self):
        res = self.client.get("/api/plugins/tweakui/tiles/%s/%s/version" % (self.project.id, self.task.id))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        version = res.json()["version"]
        self.assertEqual(len(version), 16)
        plain = self.client.get(self.url, HTTP_ACCEPT="image/webp,*/*")
        lasting = self.client.get(self.url + "?v=" + version, HTTP_ACCEPT="image/webp,*/*")
        self.assertEqual(lasting["Cache-Control"], "private, max-age=31536000, immutable")
        self.assertEqual(lasting["X-TweakUI-Cache"], "hit")
        self.assertEqual(lasting["ETag"], plain["ETag"])
        stale = self.client.get(self.url + "?v=0123456789abcdef", HTTP_ACCEPT="image/webp,*/*")
        self.assertEqual(stale["Cache-Control"], "private, no-cache")
        # Processed again: another version
        stat = os.stat(self.raster)
        os.utime(self.raster, ns=(stat.st_atime_ns, stat.st_mtime_ns + 10 ** 9))
        again = self.client.get("/api/plugins/tweakui/tiles/%s/%s/version" % (self.project.id, self.task.id)).json()["version"]
        self.assertNotEqual(again, version)
        self.assertEqual(self.client.get(self.url + "?v=" + version)["Cache-Control"], "private, no-cache")
        User.objects.create_user(username="versionother", password="test1234")
        other = self.login("versionother").get("/api/plugins/tweakui/tiles/%s/%s/version" % (self.project.id, self.task.id))
        self.assertIn(other.status_code, (status.HTTP_403_FORBIDDEN, status.HTTP_404_NOT_FOUND))

    def test_a_prune_drops_the_least_recently_used_tiles_and_deleted_tasks_folders(self):
        def tile(task, name, size, age):
            os.makedirs(os.path.join(self.folder, task), exist_ok=True)
            path = os.path.join(self.folder, task, name)
            with open(path, "wb") as f:
                f.write(b"x" * size)
            os.utime(path, (1000 - age, 1000 - age))
        tile("a", "old.jpg", 400, 30)
        tile("a", "mid.jpg", 400, 20)
        tile("a", "new.jpg", 400, 10)
        tile("gone", "any.jpg", 400, 0)
        self.assertEqual(tile_cache.prune(limit=1000, task_ids={"a"}), 400 * 2)
        self.assertEqual(sorted(self.kept()), ["mid.jpg", "new.jpg"])
        self.assertFalse(os.path.exists(os.path.join(self.folder, "gone")))
        self.assertEqual(tile_cache.prune(limit=1000, task_ids={"a"}), 800)


ACCESS_PAGE = "/plugins/tweakui/admin/"


class TestAccess(TweakUITestCase):
    """Administration > TweakUI: superusers withhold Tile Cache, Preload Tile Panning, Storage View and Performance View
    from users (access.py)"""

    def setUp(self):
        super().setUp()
        self.admin = self.login("testsuperuser")
        User.objects.create_user(username="teststaff", password="test1234", is_staff=True)

    def withhold(self, **changes):
        res = self.admin.patch(ACCESS, json.dumps(changes), content_type="application/json")
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content)
        return res.json()

    def test_only_superusers_see_the_page_and_change_what_users_may_have(self):
        for client in (self.client, self.login("teststaff")):
            self.assertEqual(client.get(ACCESS_PAGE).status_code, status.HTTP_403_FORBIDDEN)
            self.assertEqual(client.get(ACCESS).status_code, status.HTTP_403_FORBIDDEN)
            res = client.patch(ACCESS, json.dumps({"storage_view": False}), content_type="application/json")
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(Client().get(ACCESS_PAGE).status_code, status.HTTP_302_FOUND)
        res = self.admin.get(ACCESS_PAGE)
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        body = res.content.decode()
        self.assertIn("Available to Users", body)
        self.assertRegex(body, r'data-access="storage_view" checked>\s*Storage View\s*</label>')
        self.assertRegex(body, r'data-access="storage_view" checked')
        self.assertRegex(body, r'data-access="performance_view" checked')
        strict = Client(enforce_csrf_checks=True)
        strict.login(username="testsuperuser", password="test1234")
        res = strict.patch(ACCESS, json.dumps({"storage_view": False}), content_type="application/json")
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.admin.get(ACCESS).json(), {"tile_cache": True, "load_ahead_on": True, "storage_view": True, "performance_view": True})

    def test_webodm_4_1_lists_the_page_last_in_administration_for_superusers_and_gives_it_a_cog(self):
        plugin = get_plugin_by_name("tweakui")
        self.assertEqual(plugin.settings_button_url(), ACCESS_PAGE)
        link = 'href="%s"' % ACCESS_PAGE
        if "admin_only" not in inspect.signature(Menu).parameters:
            # Before 4.1.0 WebODM calls neither, and main.js adds the link
            self.assertEqual(plugin.admin_menu(), [])
            self.assertNotContains(self.admin.get("/dashboard/"), link)
            return
        [menu] = plugin.admin_menu()
        self.assertEqual((str(menu.label), menu.link, menu.css_icon, menu.admin_only),
                         ("TweakUI", ACCESS_PAGE, "fa fa-sliders-h fa-fw", True))
        body = self.admin.get("/dashboard/").content.decode()
        self.assertLess(body.index('href="/admin/app/"'), body.index(link))
        self.assertNotContains(self.login("teststaff").get("/dashboard/"), link)
        self.assertContains(self.admin.get("/admin/app/plugin/"), link + '><i class="fa fa-cog"></i>')

    def test_both_are_available_until_withheld_and_only_known_features_take_a_bool(self):
        self.assertEqual(self.withhold(storage_view=False), {"tile_cache": True, "load_ahead_on": True, "storage_view": False, "performance_view": True})
        for bad in ({"theme": False}, {"performance_view": "no"}, ["storage_view"]):
            res = self.admin.patch(ACCESS, json.dumps(bad), content_type="application/json")
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, bad)
        self.assertEqual(self.withhold(storage_view=True), {"tile_cache": True, "load_ahead_on": True, "storage_view": True, "performance_view": True})
        body = self.admin.get(ACCESS_PAGE).content.decode()
        self.assertRegex(body, r'data-access="storage_view" checked')

    def test_a_withheld_setting_is_off_for_users_and_their_choice_comes_back_when_given_back(self):
        self.patch({"storage_view": True, "performance_view": True})
        self.withhold(storage_view=False)
        self.assertEqual(self.script_settings(self.client)["storage_view"], False)
        self.assertEqual(self.script_settings(self.client)["performance_view"], True)
        # Turning it on is refused; saving another setting keeps the user's choice
        res = self.patch({"storage_view": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("Turned off by your administrator", res.json()["detail"])
        self.assertEqual(self.patch({"surprise_me": True}).json()["storage_view"], False)
        self.withhold(storage_view=True)
        self.assertEqual(self.script_settings(self.client)["storage_view"], True)

    def test_a_withheld_setting_is_greyed_with_the_reason_on_the_settings_page(self):
        self.patch({"performance_view": True})
        self.withhold(performance_view=False)
        body = self.client.get("/plugins/tweakui/").content.decode()
        self.assertRegex(body, r'data-setting="performance_view" disabled>')
        self.assertIn("Turned off by your administrator.", body)
        self.assertRegex(body, r'data-setting="storage_view">')
        body = self.admin.get("/plugins/tweakui/").content.decode()
        self.assertNotIn("Turned off by your administrator.", body)

    def test_withheld_preload_tile_panning_is_off_on_the_map_and_greyed_but_its_distance_is_kept(self):
        self.patch({"load_ahead_on": True, "load_ahead": 150})
        self.withhold(load_ahead_on=False)
        settings = self.script_settings(self.client)
        self.assertEqual((settings["load_ahead_on"], settings["load_ahead"]), (False, 150))
        body = self.client.get("/plugins/tweakui/").content.decode()
        self.assertRegex(body, r'data-setting="load_ahead_on" disabled>')
        self.assertEqual(self.patch({"load_ahead_on": True}, self.admin).json()["load_ahead_on"], True)
        self.withhold(load_ahead_on=True)
        self.assertEqual(self.script_settings(self.client)["load_ahead_on"], True)

    def test_a_withheld_feature_s_page_and_api_answer_403_to_users_and_staff_but_not_superusers(self):
        project = Project.objects.create(owner=User.objects.get(username="testuser"), name="Mine")
        task = Task.objects.create(project=project, name="T")
        task_api = "/api/plugins/tweakui/storage/%s/%s" % (project.id, task.id)
        self.withhold(storage_view=False, performance_view=False)
        for client in (self.client, self.login("teststaff")):
            res = client.get("/plugins/tweakui/storage/")
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
            self.assertIn("Storage View is turned off by your administrator.", res.content.decode())
            res = client.get("/plugins/tweakui/performance/")
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
            self.assertIn("Performance View is turned off by your administrator.", res.content.decode())
            for url in ("/api/plugins/tweakui/storage", "/api/plugins/tweakui/performance", task_api):
                self.assertEqual(client.get(url).status_code, status.HTTP_403_FORBIDDEN, url)
        self.assertEqual(self.admin.get("/plugins/tweakui/storage/").status_code, status.HTTP_200_OK)
        self.assertEqual(self.admin.get("/api/plugins/tweakui/storage").status_code, status.HTTP_200_OK)
        with mock.patch("coreplugins.tweakui.performance.report", return_value={}):
            self.assertEqual(self.admin.get("/api/plugins/tweakui/performance").status_code, status.HTTP_200_OK)
        self.withhold(storage_view=True)
        self.assertEqual(self.client.get("/plugins/tweakui/storage/").status_code, status.HTTP_200_OK)
        self.assertEqual(self.client.get(task_api).status_code, status.HTTP_200_OK)


class ExportTestCase(TweakUITestCase):
    """2D Map > Advanced Map Export (export.py): a task (Field 7) with WebODM's orthophoto fixture (212 x 212
    px of RGBA at about 0.5 m, EPSG:32615), the setting on, and the helpers of the export tests"""

    def setUp(self):
        super().setUp()
        from osgeo import gdal
        self.tmp = tempfile.mkdtemp()
        patcher = mock.patch.object(export, "tmp_folder", lambda: self.tmp)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.user = User.objects.get(username="testuser")
        self.project = Project.objects.create(owner=self.user, name="Export test")
        self.task = Task.objects.create(project=self.project, name="Field 7", available_assets=["orthophoto.tif"])
        self.raster = self.task.assets_path("odm_orthophoto", "odm_orthophoto.tif")
        os.makedirs(os.path.dirname(self.raster), exist_ok=True)
        shutil.copy(os.path.join("app", "fixtures", "orthophoto.tif"), self.raster)
        self.gt = gdal.Open(self.raster).GetGeoTransform()
        self.url = "/api/plugins/tweakui/export/%s/%s" % (self.project.id, self.task.id)
        self.assertEqual(self.patch({"ortho_export": True}).status_code, status.HTTP_200_OK)

    def tearDown(self):
        path = self.task.task_path()
        if os.path.isdir(path) and str(self.task.id) in path:
            shutil.rmtree(path)
        shutil.rmtree(self.tmp, ignore_errors=True)
        super().tearDown()

    # The orthophoto's point at a fraction of its width and height (0, 0 its top left), in longitude and latitude
    def lonlat(self, fx, fy):
        from osgeo import osr
        utm, wgs = osr.SpatialReference(), osr.SpatialReference()
        utm.ImportFromEPSG(32615)
        wgs.ImportFromEPSG(4326)
        for srs in (utm, wgs):
            srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        x = self.gt[0] + fx * 212 * self.gt[1]
        y = self.gt[3] + fy * 212 * self.gt[5]
        lon, lat, _z = osr.CoordinateTransformation(utm, wgs).TransformPoint(x, y)
        return [lon, lat]

    def utm(self, fx, fy):
        """The orthophoto's point at a fraction of its width and height, in its CRS (UTM 15N)"""
        return self.gt[0] + fx * 212 * self.gt[1], self.gt[3] + fy * 212 * self.gt[5]

    def compare(self, path, step=5):
        """Each sampled opaque pixel of a turned RGBA export against the orthophoto's pixel under its centre, and
        against the one under it if the file were read north up: (median difference turned, north up, count)"""
        from osgeo import gdal
        src = gdal.Open(self.raster)
        source = src.ReadAsArray().astype(np.float64)
        ds = gdal.Open(path)
        out = ds.ReadAsArray().astype(np.float64)
        gt = ds.GetGeoTransform()
        res = math.hypot(gt[1], gt[4])
        turned, north = [], []
        for row in range(0, ds.RasterYSize, step):
            for col in range(0, ds.RasterXSize, step):
                if out[3, row, col] < 255:
                    continue
                for (x, y), into in ((turned_centre(gt, col, row), turned),
                                     ((gt[0] + (col + 0.5) * res, gt[3] - (row + 0.5) * res), north)):
                    sc, sr = int((x - self.gt[0]) / self.gt[1]), int((y - self.gt[3]) / self.gt[5])
                    if 0 <= sc < 212 and 0 <= sr < 212 and source[3, sr, sc] == 255:
                        into.append(np.abs(out[:3, row, col] - source[:3, sr, sc]).mean())
        return float(np.median(turned)), float(np.median(north)) if north else 255.0, len(turned)

    def polygon(self, *fractions):
        ring = [self.lonlat(fx, fy) for fx, fy in fractions]
        return {"type": "Polygon", "coordinates": [ring + [ring[0]]]}

    def rectangle(self, x0, y0, x1, y1):
        return self.polygon((x0, y0), (x1, y0), (x1, y1), (x0, y1))

    def post(self, data, client=None):
        return (client or self.client).post(self.url, json.dumps(data), content_type="application/json")

    def dry(self, data):
        res = self.post(dict(data, dry_run=True))
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:300])
        return res.json()

    def plan(self, data):
        return export.plan(Task.objects.get(pk=self.task.pk), data)

    def make(self, data, **kwargs):
        p = self.plan(data)
        p["job"].update(kwargs.pop("job", {}))
        return p, export.make(p["job"], **kwargs)

    def unzip(self, result):
        """A zip result's files, extracted to a folder of their own: {name: path}"""
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        with zipfile.ZipFile(result["file"]) as z:
            z.extractall(folder)
            return {name: os.path.join(folder, name) for name in z.namelist()}

    def set_crop(self, geojson):
        # A GeoJSON geometry in WebODM 4.0.0, a GEOS polygon in 3.3.2; update() skips save()'s clip to the extents
        if type(Task._meta.get_field("crop")).__name__ == "JSONField":
            crop = geojson
        else:
            from django.contrib.gis.geos import GEOSGeometry
            crop = GEOSGeometry(json.dumps(geojson), srid=4326)
        Task.objects.filter(pk=self.task.pk).update(crop=crop)

    def fake_tools(self, **bodies):
        """gdalwarp, gdal_translate and ogr2ogr first on PATH, each running its body (sh) or, for one not given,
        failing; each that runs adds its name to a log: (folder, log)"""
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        log = os.path.join(folder, "ran.log")
        for name in ("gdalwarp", "gdal_translate", "ogr2ogr"):
            body = bodies.get(name, 'echo "not meant to run" >&2; exit 99')
            path = os.path.join(folder, name)
            with open(path, "w") as f:
                f.write("#!/bin/sh\necho %s >> %s\n%s\n" % (name, log, body.replace("PIDFILE", folder + "/pid")))
            os.chmod(path, 0o755)
        patcher = mock.patch.dict(os.environ, {"PATH": folder + os.pathsep + os.environ.get("PATH", "")})
        patcher.start()
        self.addCleanup(patcher.stop)
        return folder, log

    def ran(self, log):
        if not os.path.isfile(log):
            return []
        with open(log) as f:
            return f.read().split()

    def assertGone(self, pid_file):
        with open(pid_file) as f:
            pid = int(f.read().strip())
        with self.assertRaises(ProcessLookupError):
            os.kill(pid, 0)



class TestOrthophotoExport(ExportTestCase):
    """Advanced Map Export of one task: the API's checks and figures, and the job (export.make) run directly,
    with its failures made to happen through fake GDAL tools first on PATH"""

    # The API

    def test_the_api_answers_only_a_user_with_the_setting_on_who_may_see_the_task(self):
        self.assertEqual(self.client.get(self.url).status_code, status.HTTP_200_OK)
        self.patch({"ortho_export": False})
        res = self.client.get(self.url)
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.assertIn("Advanced Map Export is off", res.json()["detail"])
        self.assertEqual(self.post({"dry_run": True}).status_code, status.HTTP_403_FORBIDDEN)
        self.patch({"ortho_export": True})
        other = self.login("testuser2")
        self.patch({"ortho_export": True}, other)
        self.assertEqual(other.get(self.url).status_code, status.HTTP_404_NOT_FOUND)
        wrong = "/api/plugins/tweakui/export/%s/%s" % (self.project.id + 1000, self.task.id)
        self.assertEqual(self.client.get(wrong).status_code, status.HTTP_404_NOT_FOUND)
        # A public task's viewer without an account has the defaults: the feature off
        Task.objects.filter(pk=self.task.pk).update(public=True)
        self.assertEqual(Client().get(self.url).status_code, status.HTTP_403_FORBIDDEN)

    def test_get_describes_the_orthophoto(self):
        res = self.client.get(self.url).json()
        self.assertEqual(res["name"], "Field 7")
        self.assertEqual((res["width"], res["height"]), (212, 212))
        self.assertAlmostEqual(res["resolution"], abs(self.gt[1]))
        self.assertAlmostEqual(res["resolution_y"], abs(self.gt[5]))
        self.assertEqual((res["crs"]["epsg"], res["crs"]["units"]), (32615, "m"))
        self.assertEqual([b["color"] for b in res["bands"]], ["red", "green", "blue", "alpha"])
        self.assertTrue(res["rgb"])
        self.assertFalse(res["crop"])
        self.assertEqual(res["formats"], ["gtiff-raw", "gtiff-cad", "jpg", "png", "kmz"])

    def test_without_an_orthophoto_the_api_answers_404(self):
        os.remove(self.raster)
        res = self.client.get(self.url)
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(res.json()["detail"], "This task has no orthophoto")
        self.assertEqual(self.post({"dry_run": True}).status_code, status.HTTP_404_NOT_FOUND)

    def test_a_dry_run_gives_the_size_resolution_and_file_name_for_a_scale_or_a_resolution(self):
        full = self.dry({})
        self.assertEqual((full["width"], full["height"], full["full_size"], full["unchanged"]), (212, 212, True, True))
        self.assertAlmostEqual(full["resolution_y"], abs(self.gt[5]))
        self.assertEqual(full["filename"], "Field-7-orthophoto.tif")
        self.assertEqual(full["estimated_bytes"], 212 * 212 * 4)
        quarter = self.dry({"scale": 4})
        self.assertAlmostEqual(quarter["resolution"], abs(self.gt[1]) * 4)
        self.assertEqual(quarter["resolution_y"], quarter["resolution"])
        self.assertEqual((quarter["width"], quarter["height"], quarter["unchanged"]), (53, 53, False))
        self.assertEqual(quarter["filename"], "Field-7-orthophoto-2m.tif")
        metre = self.dry({"resolution": 1, "scale": 4, "format": "png"})
        self.assertEqual((metre["resolution"], metre["width"]), (1, 107))
        self.assertEqual(metre["filename"], "Field-7-orthophoto-1m.zip")
        self.assertEqual(self.dry({"scale": 8, "format": "jpg"})["filename"], "Field-7-orthophoto-4m.zip")
        self.assertEqual(self.dry({"resolution": 0.8})["filename"], "Field-7-orthophoto-80cm.tif")

    def test_an_area_is_snapped_to_the_orthophotos_pixels_and_named_area(self):
        p = self.plan({"area": self.rectangle(0.2, 0.2, 0.6, 0.5), "scale": 2})
        xres, yres = p["job"]["tr"]
        xmin, _ymin, xmax, ymax = p["job"]["te"]
        for offset, res in (((xmin - self.gt[0]) / xres, xres), ((self.gt[3] - ymax) / yres, yres)):
            self.assertAlmostEqual(offset, round(offset), places=6)
        # The area's corners, within a pixel of the extent
        self.assertLess(abs(xmin - (self.gt[0] + 0.2 * 212 * self.gt[1])), xres)
        self.assertLess(abs(ymax - (self.gt[3] + 0.2 * 212 * self.gt[5])), yres)
        self.assertEqual(p["width"], round((xmax - xmin) / xres))
        self.assertTrue(40 <= p["width"] <= 44, p["width"])
        self.assertEqual(p["filename"], "Field-7-orthophoto-area-1m.zip")
        self.assertFalse(p["unchanged"])

    def test_a_typed_rectangle_is_built_square_to_the_grid_from_its_corner_at_exactly_its_size(self):
        # Drawn on the map from (0.2, 0.2): 40 m east, 30 m south; the area as drawn is close, not exact
        rect = {"corner": self.lonlat(0.2, 0.2), "width": 40, "height": -30}
        area = self.rectangle(0.2, 0.2, 0.6, 0.5)
        x0, y0 = self.utm(0.2, 0.2)
        p = self.plan({"area": area, "rect": rect, "resolution": 1})
        xmin, ymin, xmax, ymax = p["job"]["te"]
        for got, want in ((xmin, x0), (ymax, y0), (xmax, x0 + 40), (ymin, y0 - 30)):
            self.assertAlmostEqual(got, want, places=6)
        self.assertEqual((p["width"], p["height"]), (40, 30))
        self.assertEqual(p["ground"], [40, 30])
        full = self.plan({"area": area, "rect": rect})
        self.assertTrue(full["full_size"])
        self.assertEqual((full["width"], full["height"]), (round(40 / abs(self.gt[1])), round(30 / abs(self.gt[5]))))
        # A resolution that doesn't divide it: whole pixels, a little over, and the ground size says so
        odd = self.dry({"area": area, "rect": rect, "resolution": 0.7})
        self.assertEqual((odd["width"], odd["height"]), (58, 43))
        self.assertAlmostEqual(odd["ground"][0], 58 * 0.7)

    def test_a_typed_rectangle_past_the_orthophotos_edge_keeps_its_size(self):
        rect = {"corner": self.lonlat(0.8, 0.8), "width": 60, "height": -60}
        p = self.plan({"area": self.rectangle(0.8, 0.8, 1.3, 1.3), "rect": rect, "resolution": 1})
        self.assertEqual((p["width"], p["height"]), (60, 60))
        # The file: that many pixels from the corner (the Background past the edge)
        p, result = self.make({"area": self.rectangle(0.8, 0.8, 1.3, 1.3), "rect": rect, "resolution": 1,
                               "format": "gtiff-raw"})
        from osgeo import gdal
        tif = next(path for name, path in self.unzip(result).items() if name.endswith(".tif"))
        ds = gdal.Open(tif)
        self.assertEqual((ds.RasterXSize, ds.RasterYSize), (60, 60))
        gt = ds.GetGeoTransform()
        x0, y0 = self.utm(0.8, 0.8)
        # To a hundredth of a millimetre (GDAL's tools take the extent as text)
        self.assertAlmostEqual(gt[0], x0, places=5)
        self.assertAlmostEqual(gt[3], y0, places=5)

    def test_a_typed_rectangle_in_feet_is_its_metres_in_feet_and_in_degrees_is_the_area_as_drawn(self):
        rect = {"corner": self.lonlat(0.2, 0.2), "width": 40, "height": -30}
        area = self.rectangle(0.2, 0.2, 0.6, 0.5)
        feet = self.plan({"area": area, "rect": rect, "epsg": 2287, "resolution": 2})
        xmin, _ymin, xmax, _ymax = feet["job"]["te"]
        us_foot = 1200 / 3937
        # 40 m is 131.23 US ft: whole 2 ft pixels from the corner
        self.assertAlmostEqual(xmax - xmin, 2 * math.ceil(40 / us_foot / 2), places=6)
        self.assertAlmostEqual(feet["ground"][1], 2 * math.ceil(30 / us_foot / 2))
        degrees = self.plan({"area": area, "rect": rect, "epsg": 4326, "resolution": 0.00001})
        drawn = self.plan({"area": area, "epsg": 4326, "resolution": 0.00001})
        self.assertEqual(degrees["job"]["te"], drawn["job"]["te"])

    def test_a_typed_rectangle_it_cant_build_is_a_400_with_a_sentence(self):
        area = self.rectangle(0.2, 0.2, 0.6, 0.5)
        corner = self.lonlat(0.2, 0.2)
        for rect, sentence in (
                ("x", "The rectangle must be an object"),
                ({"corner": [corner[0]], "width": 40, "height": 30}, "The rectangle's corner must be a longitude and latitude"),
                ({"corner": [200, 0], "width": 40, "height": 30}, "The rectangle's corner must be a longitude and latitude"),
                ({"corner": corner, "width": 0, "height": 30}, "The rectangle's width and height must be more than 0"),
                ({"corner": corner, "width": 40, "height": True}, "The rectangle's width and height must be more than 0"),
                ({"corner": corner, "width": 200000, "height": 30}, "The rectangle's width and height must be more than 0")):
            res = self.post({"area": area, "rect": rect, "dry_run": True})
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, rect)
            self.assertIn(sentence, res.json()["detail"])

    def test_another_crs_gives_its_units_and_the_resolution_carried_into_it(self):
        mercator = self.dry({"epsg": 3857, "format": "png"})
        self.assertEqual((mercator["crs"]["epsg"], mercator["units"]), (3857, "m"))
        # NAD83 / Wisconsin North (ftUS): about 0.5 m in US survey feet
        feet = self.dry({"epsg": "2287", "scale": 2})
        self.assertEqual((feet["crs"]["epsg"], feet["units"]), (2287, "ftUS"))
        self.assertTrue(3.0 < feet["resolution"] < 3.6, feet["resolution"])
        self.assertRegex(feet["filename"], r"^Field-7-orthophoto-3\.\d+ft\.tif$")
        self.assertFalse(self.dry({"epsg": 32615})["unchanged"] is False)

    def test_each_request_it_cant_do_is_a_400_with_a_sentence(self):
        far = {"type": "Polygon", "coordinates": [[[10, 10], [10.01, 10], [10.01, 10.01], [10, 10]]]}
        a, b, c, d = self.lonlat(0.2, 0.2), self.lonlat(0.6, 0.2), self.lonlat(0.6, 0.6), self.lonlat(0.2, 0.6)
        bowtie = {"type": "Polygon", "coordinates": [[a, c, b, d, a]]}
        many = {"type": "Polygon", "coordinates": [[a] * 1001]}
        for data, sentence in (
                ({"format": "tiff"}, "Unknown format: tiff"),
                ({"background": "pink"}, "Background must be white or transparent"),
                ({"epsg": "abc"}, "EPSG must be a whole number"),
                ({"epsg": 999999}, "Unknown EPSG code: 999999"),
                ({"scale": 0.5}, "Scale must be at least 1"),
                ({"scale": "x"}, "Scale must be a number"),
                ({"scale": 5000}, "Scale must be at most 1000"),
                ({"resolution": -1}, "Resolution must be more than 0"),
                ({"resolution": 0.1}, "That is finer than the orthophoto's own"),
                ({"area": {"type": "Point", "coordinates": [0, 0]}}, "The area must be a GeoJSON Polygon"),
                ({"area": far}, "The area is outside the orthophoto"),
                ({"area": bowtie}, "The area crosses itself"),
                ({"area": many}, "The area has more than 1000 points"),
                ({"area": {"type": "Polygon", "coordinates": [[[200, 0], [0, 1], [1, 1], [200, 0]]]}},
                 "The area has a point outside longitude"),
                ({"area": "{not json"}, "The area is not GeoJSON")):
            res = self.post(dict(data, dry_run=True))
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, data)
            self.assertIn(sentence, res.json()["detail"], data)

    def test_the_rgb_formats_refuse_an_orthophoto_without_8_bit_red_green_and_blue(self):
        from osgeo import gdal
        src = gdal.Open(self.raster)
        os.remove(self.raster)
        ds = gdal.GetDriverByName("GTiff").Create(self.raster, 50, 40, 5, gdal.GDT_UInt16)
        ds.SetGeoTransform(src.GetGeoTransform())
        ds.SetProjection(src.GetProjection())
        ds = src = None
        self.assertFalse(self.client.get(self.url).json()["rgb"])
        for fmt in ("gtiff-cad", "jpg", "png", "kmz"):
            res = self.post({"format": fmt, "dry_run": True})
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, fmt)
            self.assertIn("export it as GeoTIFF (Raw)", res.json()["detail"])
        raw = self.dry({"format": "gtiff-raw", "scale": 2})
        self.assertEqual(raw["estimated_bytes"], 25 * 20 * 5 * 2)

    def test_jpeg_s_and_geotiff_cad_s_size_limits_and_the_servers_disk_space(self):
        with mock.patch.object(export, "JPEG_LIMIT", 100):
            res = self.post({"format": "jpg", "dry_run": True})
            self.assertIn("212 x 212 px is too large for JPEG", res.json()["detail"])
            self.assertEqual(self.dry({"format": "jpg", "scale": 4})["width"], 53)
        with mock.patch.object(export, "CAD_LIMIT", 1000):
            res = self.post({"format": "gtiff-cad", "dry_run": True})
            self.assertIn("too large for a GeoTIFF (CAD)", res.json()["detail"])
        usage = shutil.disk_usage(self.tmp)._replace(free=1000)
        with mock.patch.object(export.shutil, "disk_usage", return_value=usage):
            res = self.post({"scale": 2, "dry_run": True})
            self.assertIn("The server hasn't the disk space for this export", res.json()["detail"])

    def test_an_export_starts_a_worker_job_and_an_unchanged_one_answers_webodms_download(self):
        with mock.patch("app.plugins.worker.run_function_async") as run:
            run.return_value.task_id = "job-1"
            res = self.post({"scale": 2, "format": "png"})
            self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:300])
            self.assertEqual(res.json(), {"celery_task_id": "job-1", "filename": "Field-7-orthophoto-1m.zip",
                                          "deadline": export.DEADLINE_BASE + export.QUEUE_ALLOWANCE})
            args, kwargs = run.call_args
            self.assertIs(args[0], export.make)
            self.assertEqual(args[1]["format"], "png")
            self.assertTrue(args[1]["folder"].startswith(self.tmp))
            self.assertEqual(kwargs, {"with_progress": True, "with_cancel": True})
            res = self.post({})
            self.assertEqual(res.json(), {"url": "/api/projects/%s/tasks/%s/download/orthophoto.tif"
                                                 % (self.project.id, self.task.id),
                                          "filename": "Field-7-orthophoto.tif"})
            self.assertEqual(run.call_count, 1)

    def test_an_unexpected_error_is_a_500_with_a_sentence(self):
        with mock.patch.object(export, "plan", side_effect=RuntimeError("boom")):
            res = self.post({"scale": 2})
        self.assertEqual(res.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        self.assertEqual(res.json()["detail"], "The export could not be started: boom")

    # The job

    def test_geotiff_raw_of_an_area_keeps_every_band_at_full_size_on_the_orthophotos_grid(self):
        from osgeo import gdal, ogr
        p, result = self.make({"area": self.rectangle(0.2, 0.2, 0.6, 0.5)})
        self.assertNotIn("error", result)
        files = self.unzip(result)
        name = "Field-7-orthophoto-area"
        self.assertEqual(sorted(files), ["Field-7-orthophoto-area.tif", "boundary.dxf", "boundary.geojson"])
        self.assertEqual(os.listdir(p["job"]["folder"]), [name + ".zip"])
        ds = gdal.Open(files[name + ".tif"])
        self.assertEqual((ds.RasterXSize, ds.RasterYSize, ds.RasterCount), (p["width"], p["height"], 4))
        gt = ds.GetGeoTransform()
        self.assertAlmostEqual(gt[1], self.gt[1])
        self.assertAlmostEqual(gt[5], self.gt[5])
        self.assertAlmostEqual((gt[0] - self.gt[0]) / gt[1], round((gt[0] - self.gt[0]) / gt[1]), places=6)
        self.assertIn('"EPSG","32615"', ds.GetProjection().replace(" ", ""))
        self.assertEqual(ds.GetMetadataItem("COMPRESSION", "IMAGE_STRUCTURE"), "DEFLATE")
        dxf = ogr.Open(files["boundary.dxf"])
        self.assertEqual(dxf.GetLayer(0).GetFeatureCount(), 1)
        with open(files["boundary.geojson"]) as f:
            self.assertEqual(json.load(f)["features"][0]["geometry"]["type"], "Polygon")

    def test_the_boundary_dxf_is_written_by_a_gdal_that_refuses_fields_dxf_cant_hold(self):
        # GDAL 3.13 (WebODM's Windows app) stops on a field the DXF driver can't create, where 3.8 only warns
        real = shutil.which("ogr2ogr")
        _folder, log = self.fake_tools(
            gdalwarp='exec %s "$@"' % shutil.which("gdalwarp"),
            gdal_translate='exec %s "$@"' % shutil.which("gdal_translate"),
            ogr2ogr='for a; do last="$a"; done\n'
                    'if grep -q \'"properties": {}\' "$last"; then exec %s "$@"; fi\n'
                    'echo "ERROR 1: DXF layer does not support arbitrary field creation" >&2; exit 1' % real)
        _p, result = self.make({"area": self.rectangle(0.2, 0.2, 0.6, 0.5)})
        self.assertNotIn("error", result)
        self.assertIn("ogr2ogr", self.ran(log))
        files = self.unzip(result)
        self.assertEqual(sorted(files), ["Field-7-orthophoto-area.tif", "boundary.dxf", "boundary.geojson"])
        with open(files["boundary.geojson"]) as f:
            self.assertEqual(json.load(f)["features"][0]["properties"], {"name": "Field-7-orthophoto-area"})

    def test_geotiff_cad_is_a_classic_striped_deflate_rgb_tiff_laid_on_white(self):
        from osgeo import gdal
        triangle = self.polygon((0.1, 0.1), (0.9, 0.1), (0.9, 0.9))
        _p, result = self.make({"area": triangle, "scale": 2, "format": "gtiff-cad"})
        files = self.unzip(result)
        path = files["Field-7-orthophoto-area-1m.tif"]
        with open(path, "rb") as f:
            self.assertEqual(f.read(4), b"II*\x00")  # a classic TIFF, not a BigTIFF (II+)
        ds = gdal.Open(path)
        self.assertEqual(ds.RasterCount, 3)
        self.assertEqual(ds.GetRasterBand(1).GetBlockSize(), [ds.RasterXSize, 16])
        self.assertEqual(ds.GetMetadataItem("COMPRESSION", "IMAGE_STRUCTURE"), "DEFLATE")
        # Below the triangle's diagonal is outside the area: white
        corner = [ds.GetRasterBand(i).ReadAsArray(0, ds.RasterYSize - 1, 1, 1)[0][0] for i in (1, 2, 3)]
        self.assertEqual(corner, [255, 255, 255])

    def test_jpeg_comes_zipped_with_its_world_file_prj_and_crs_and_the_world_file_alone_places_it(self):
        from osgeo import gdal
        p, result = self.make({"scale": 4, "format": "jpg"})
        files = self.unzip(result)
        name = "Field-7-orthophoto-2m"
        self.assertEqual(sorted(files), [name + ".jgw", name + ".jpg", name + ".jpg.aux.xml", name + ".prj"])
        xres, yres = p["job"]["tr"]
        xmin, _ymin, _xmax, ymax = p["job"]["te"]
        with open(files[name + ".jgw"]) as f:
            world = [float(line) for line in f.read().split()]
        for got, expected in zip(world, [xres, 0, 0, -yres, xmin + xres / 2, ymax - yres / 2]):
            self.assertAlmostEqual(got, expected, places=6)
        with open(files[name + ".prj"]) as f:
            self.assertTrue(f.read().startswith("PROJCS["))
        ds = gdal.Open(files[name + ".jpg"])
        self.assertEqual((ds.RasterXSize, ds.RasterCount), (53, 3))
        self.assertEqual(ds.GetSpatialRef().GetAuthorityCode(None), "32615")
        ds = None
        # Without GDAL's sidecar (CAD), the world file alone places it
        os.remove(files[name + ".jpg.aux.xml"])
        ds = gdal.Open(files[name + ".jpg"])
        self.assertAlmostEqual(ds.GetGeoTransform()[0], xmin, places=6)
        self.assertAlmostEqual(ds.GetGeoTransform()[5], -yres, places=6)

    def test_png_transparent_keeps_the_alpha_clear_outside_the_area(self):
        from osgeo import gdal
        triangle = self.polygon((0.1, 0.1), (0.9, 0.1), (0.9, 0.9))
        _p, result = self.make({"area": triangle, "format": "png", "background": "transparent"})
        files = self.unzip(result)
        self.assertEqual(sorted(files), ["Field-7-orthophoto-area.pgw", "Field-7-orthophoto-area.png",
                                         "Field-7-orthophoto-area.png.aux.xml", "Field-7-orthophoto-area.prj",
                                         "boundary.dxf", "boundary.geojson"])
        ds = gdal.Open(files["Field-7-orthophoto-area.png"])
        self.assertEqual(ds.RasterCount, 4)
        alpha = ds.GetRasterBand(4).ReadAsArray()
        self.assertEqual(alpha[-1][0], 0)
        self.assertEqual(alpha[2][-3], 255)

    def test_kmz_is_a_super_overlay(self):
        _p, result = self.make({"scale": 2, "format": "kmz"})
        self.assertTrue(result["file"].endswith("Field-7-orthophoto-1m.kmz"), result)
        with zipfile.ZipFile(result["file"]) as z:
            self.assertIn("doc.kml", z.namelist())

    def test_the_tasks_crop_cuts_a_whole_export(self):
        self.set_crop(self.rectangle(0.25, 0.25, 0.75, 0.75))
        self.assertTrue(self.client.get(self.url).json()["crop"])
        p, result = self.make({})
        self.assertFalse(p["unchanged"])
        self.assertTrue(104 <= p["width"] <= 108, p["width"])
        self.assertTrue(result["file"].endswith("Field-7-orthophoto.tif"), result)
        # An area half outside the crop is cut to it
        p = self.plan({"area": self.rectangle(0.5, 0.25, 0.95, 0.75)})
        self.assertTrue(50 <= p["width"] <= 55, p["width"])
        res = self.post({"area": self.rectangle(0.8, 0.8, 0.95, 0.95), "dry_run": True})
        self.assertEqual(res.json()["detail"], "The area is outside the task's crop")

    def test_a_crop_it_cant_read_refuses_the_export_rather_than_export_more(self):
        with mock.patch.object(export, "_crop_json", return_value='{"type": "Point", "coordinates": [0, 0]}'):
            res = self.post({"dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.json()["detail"], "The task's crop can't be read")

    def test_progress_goes_up_to_100(self):
        seen = []
        _p, result = self.make({"scale": 2, "format": "png"}, progress_callback=lambda s, perc: seen.append(perc))
        self.assertIn("file", result)
        self.assertEqual(seen[-1], 100)
        self.assertEqual(seen, sorted(seen))

    def test_gdal_s_progress_output_is_read_as_it_comes(self):
        # As both pinned images' gdalwarp writes it (captured 2026-11-30, GDAL 3.8.4 and 3.4.1)
        _folder, log = self.fake_tools(gdalwarp=(
            "echo 'Using band 4 of source image as alpha.'; echo 'Creating output file that is 106P x 106L.'\n"
            "printf 'Processing bands.vrt [1/1] : 0...10...20...30.'; sleep 1.3\n"
            "printf '..40...50...60.'; sleep 1.3\n"
            "printf '..70...80...90...100 - done.\\n'\n"
            'for last; do :; done; : > "$last"'))
        seen = []
        _p, result = self.make({"scale": 2}, progress_callback=lambda s, perc: seen.append(perc))
        self.assertIn("file", result)
        self.assertEqual(self.ran(log), ["gdalwarp"])
        self.assertTrue(any(0 < v < 90 for v in seen), seen)
        self.assertEqual(seen[-1], 100)

    def test_a_failing_gdal_tool_s_message_is_the_job_s_error_and_its_folder_is_removed(self):
        _folder, log = self.fake_tools(gdalwarp='echo "Warning 1: a detail" >&2; echo "ERROR 1: something broke" >&2; exit 1')
        p, result = self.make({"scale": 2})
        self.assertEqual(result, {"error": "The export failed: gdalwarp failed (exit code 1): Warning 1: a detail "
                                           "ERROR 1: something broke"})
        self.assertFalse(os.path.exists(p["job"]["folder"]))
        self.assertEqual(self.ran(log), ["gdalwarp"])

    def test_a_hung_gdal_tool_is_stopped_at_the_deadline(self):
        folder, _log = self.fake_tools(gdalwarp="echo $$ > PIDFILE; exec sleep 300")
        started = time.time()
        p, result = self.make({"scale": 2}, job={"deadline": 1})
        self.assertEqual(result, {"error": "The export took too long and was stopped"})
        self.assertLess(time.time() - started, 10)
        self.assertGone(os.path.join(folder, "pid"))
        self.assertFalse(os.path.exists(p["job"]["folder"]))

    def test_a_tool_that_ignores_sigterm_is_killed(self):
        folder, _log = self.fake_tools(gdalwarp="trap '' TERM; echo $$ > PIDFILE; while :; do sleep 0.1; done")
        started = time.time()
        _p, result = self.make({"scale": 2}, job={"deadline": 1, "grace": 1})
        self.assertEqual(result["error"], "The export took too long and was stopped")
        self.assertLess(time.time() - started, 10)
        self.assertGone(os.path.join(folder, "pid"))

    def test_a_tool_killed_by_a_signal_is_reported(self):
        self.fake_tools(gdalwarp="kill -9 $$")
        _p, result = self.make({"scale": 2})
        self.assertEqual(result["error"], "The export failed: gdalwarp failed (exit code -%d): no message"
                         % signal.SIGKILL)

    def test_a_cancelled_job_stops_its_tool_and_removes_its_folder(self):
        folder, _log = self.fake_tools(gdalwarp="echo $$ > PIDFILE; exec sleep 300")
        cancel_at = time.time() + 0.5
        p, result = self.make({"scale": 2}, should_cancel=lambda: time.time() > cancel_at)
        self.assertEqual(result, {"error": "Cancelled"})
        self.assertGone(os.path.join(folder, "pid"))
        self.assertFalse(os.path.exists(p["job"]["folder"]))

    def test_a_full_disk_is_reported_as_such_from_a_tool_or_from_writing(self):
        self.fake_tools(gdalwarp='echo "ERROR 3: out.tif: No space left on device" >&2; exit 1')
        p, result = self.make({"scale": 2})
        self.assertEqual(result, {"error": "The server ran out of disk space"})
        self.assertFalse(os.path.exists(p["job"]["folder"]))

    def test_a_full_disk_while_laying_the_image_on_white_is_reported_as_such(self):
        # The job's own writing (rasterio, numpy): np.clip makes each window it writes on a white background
        with mock.patch("numpy.clip", side_effect=OSError(errno.ENOSPC, "No space left on device")):
            p, result = self.make({"scale": 2, "format": "gtiff-cad"})
        self.assertEqual(result, {"error": "The server ran out of disk space"})
        self.assertFalse(os.path.exists(p["job"]["folder"]))

    def test_an_orthophoto_removed_meanwhile_is_reported_as_such(self):
        p = self.plan({"scale": 2})
        os.remove(self.raster)
        self.assertEqual(export.make(p["job"]), {"error": "The orthophoto is no longer available"})
        self.assertFalse(os.path.exists(p["job"]["folder"]))

    def test_a_failing_progress_update_or_cancel_check_doesnt_stop_the_export(self):
        def broken(*args):
            raise RuntimeError("result backend down")
        _p, result = self.make({"scale": 2, "format": "png"}, progress_callback=broken, should_cancel=broken)
        self.assertIn("file", result)


    # The release review of 1.2.0

    def test_an_area_in_another_crs_is_densified_in_the_orthophotos_own_units(self):
        # Densified in metres with a step in degrees, a 100 m area once took 37 million points and 1.6 GB
        from osgeo import ogr
        steps = []
        real = ogr.Geometry.Segmentize

        def spy(geom, step):
            steps.append(step)
            return real(geom, step)
        with mock.patch.object(ogr.Geometry, "Segmentize", spy):
            self.dry({"area": self.rectangle(0.2, 0.2, 0.8, 0.8), "epsg": 4326})
        self.assertEqual(len(steps), 1)
        self.assertGreaterEqual(steps[0], abs(self.gt[1]))

    def test_a_task_named_with_a_leading_dash_or_a_non_latin_word_exports(self):
        # WebODM's file name then starts with "-", which GDAL took for an option
        for name, filename in (("- Field 7", "Field-7-orthophoto-1m.tif"), ("Поле 7", "7-orthophoto-1m.tif")):
            Task.objects.filter(pk=self.task.pk).update(name=name)
            p, result = self.make({"scale": 2})
            self.assertNotIn("error", result, name)
            self.assertEqual(p["filename"], filename)
            p, result = self.make({"scale": 2, "format": "png"})
            self.assertNotIn("error", result, name)

    def test_a_crop_webodm_stores_as_a_multipolygon_or_a_self_touching_ring_is_read(self):
        # 3.3.2 stores the crop cut by the extent (a MultiPolygon); 4.1.0's clip can leave a ring touching itself
        a, b = self.rectangle(0.1, 0.1, 0.4, 0.4), self.rectangle(0.6, 0.6, 0.9, 0.9)
        self.set_crop({"type": "MultiPolygon", "coordinates": [a["coordinates"], b["coordinates"]]})
        p, result = self.make({"scale": 2})
        self.assertNotIn("error", result)
        self.assertLess(p["width"], 106)
        touching = self.polygon((0.1, 0.1), (0.9, 0.1), (0.5, 0.5), (0.9, 0.9), (0.1, 0.9), (0.5, 0.5))
        self.set_crop(touching)
        p, result = self.make({"scale": 2})
        self.assertNotIn("error", result)
        # A drawn area that crosses itself is still refused
        res = self.post({"area": touching, "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("crosses itself", res.json()["detail"])

    def test_an_export_must_leave_a_tenth_of_the_disk_free(self):
        p = self.plan({"scale": 2})
        total = 1000 * p["needed"]
        usage = shutil.disk_usage(self.tmp)._replace(total=total, free=total // 10 + p["needed"] // 2)
        with mock.patch.object(export.shutil, "disk_usage", return_value=usage):
            res = self.post({"scale": 2, "dry_run": True})
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertIn("10% of the server's disk free", res.json()["detail"])
        usage = usage._replace(free=total // 10 + p["needed"] * 2)
        with mock.patch.object(export.shutil, "disk_usage", return_value=usage):
            self.dry({"scale": 2})

    def test_malformed_values_are_refused_with_a_sentence_not_a_500(self):
        # Red, green and blue named, so Plant Health gets as far as its colours
        Task.objects.filter(pk=self.task.pk).update(orthophoto_bands=[
            {"name": "red", "description": "red"}, {"name": "green", "description": "green"},
            {"name": "blue", "description": "blue"}, {"name": "alpha", "description": None}])
        for data, words in (({"format": ["png"]}, "Unknown format"), ({"layer": ["dsm"]}, "Unknown layer"),
                            ({"background": ["white"]}, "Background must be"), ({"epsg": 10 ** 12}, "Unknown EPSG code"),
                            ({"epsg": True}, "EPSG must be a whole number"),
                            ({"layer": "plant", "formula": ["VARI"]}, "Plant Health"),
                            ({"layer": "plant", "formula": "VARI", "bands": 5}, "Plant Health"),
                            ({"layer": "plant", "format": "png", "rescale": {"a": 1}}, "Rescale must be"),
                            ({"layer": "plant", "format": "png", "color_map": ["viridis"]}, "Unknown colour map")):
            res = self.post(dict(data, dry_run=True))
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, (data, res.content[:200]))
            self.assertIn(words, res.json()["detail"], data)
        # A several-layer request's layer (the project's endpoint)
        with self.assertRaisesRegex(export.ExportError, "Unknown layer"):
            export._layers({"layers": [{"layer": ["dsm"]}]})

    def test_a_crs_that_isnt_a_map_projection_or_lat_lon_is_refused(self):
        for epsg in (4978, 5773):
            res = self.post({"epsg": epsg, "dry_run": True})
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, epsg)
            self.assertIn("EPSG:%d isn't a map projection or latitude and longitude" % epsg, res.json()["detail"])

    def test_a_failed_tools_message_names_files_not_the_servers_folders(self):
        _folder, _log = self.fake_tools(gdalwarp='echo "ERROR 1: $PWD/values.tif: cannot write to %s" >&2; exit 1'
                                        % self.raster)
        _p, result = self.make({"scale": 2})
        self.assertIn("error", result)
        self.assertNotIn(self.tmp, result["error"])
        self.assertNotIn(os.path.dirname(self.raster), result["error"])
        self.assertIn("odm_orthophoto.tif", result["error"])

    def test_stop_is_heard_while_the_zip_is_written(self):
        writes = []
        real = zipfile.ZipFile.write

        def write(z, *args, **kwargs):
            writes.append(args[1] if len(args) > 1 else args[0])
            return real(z, *args, **kwargs)
        with mock.patch.object(zipfile.ZipFile, "write", write):
            _p, result = self.make({"area": self.rectangle(0.2, 0.2, 0.6, 0.5)}, should_cancel=lambda: bool(writes))
        self.assertEqual(result, {"error": "Cancelled"})
        self.assertEqual(len(writes), 1)


def turned_centre(gt, col, row):
    """A pixel's centre on a (possibly turned) geotransform: (x, y)"""
    return (gt[0] + (col + 0.5) * gt[1] + (row + 0.5) * gt[2], gt[3] + (col + 0.5) * gt[4] + (row + 0.5) * gt[5])


class TestTurnedExport(ExportTestCase):
    """Advanced Map Export turned (export.py's turn): the image's up a bearing from grid north, on a turned grid of
    square pixels, its georeferencing carrying the turn; the formats that can't hold one refuse it"""

    def test_a_turned_plan_is_a_grid_of_square_pixels_turned_by_it_around_the_area_and_named_turned(self):
        area = self.rectangle(0.2, 0.2, 0.6, 0.5)
        p = self.plan({"area": area, "resolution": 1, "turn": 30})
        turned = p["job"]["turned"]
        gt = turned["gt"]
        t = math.radians(30)
        for got, want in zip(gt[1:3] + gt[4:6], (math.cos(t), -math.sin(t), -math.sin(t), -math.cos(t))):
            self.assertAlmostEqual(got, want, places=12)
        # The top left corner on multiples of the resolution in the turned frame
        u, v = gt[0] * math.cos(t) - gt[3] * math.sin(t), gt[0] * math.sin(t) + gt[3] * math.cos(t)
        self.assertAlmostEqual(u, round(u), places=6)
        self.assertAlmostEqual(v, round(v), places=6)
        # The area's sides turned 30 degrees, in whole pixels around it
        w, h = 0.4 * 212 * abs(self.gt[1]), 0.3 * 212 * abs(self.gt[5])
        self.assertEqual((p["width"], p["height"]), (turned["width"], turned["height"]))
        for got, want in ((p["width"], w * math.cos(t) + h * math.sin(t)), (p["height"], w * math.sin(t) + h * math.cos(t))):
            self.assertTrue(want <= got <= want + 2, (got, want))
        self.assertIsNone(p["job"]["te"])
        # Every corner of the area inside the turned box
        for fx, fy in ((0.2, 0.2), (0.6, 0.2), (0.6, 0.5), (0.2, 0.5)):
            x, y = self.utm(fx, fy)
            dx, dy = x - gt[0], y - gt[3]
            col, row = dx * math.cos(t) - dy * math.sin(t), -(dx * math.sin(t) + dy * math.cos(t))
            self.assertTrue(-1e-6 <= col <= p["width"] + 1e-6 and -1e-6 <= row <= p["height"] + 1e-6, (fx, fy))
        self.assertEqual(p["filename"], "Field-7-orthophoto-area-1m-turned30.zip")
        self.assertEqual((p["turn"], p["job"]["resampling"]), (30, "average"))
        # A quarter turn swaps the sides; no turn is the export as before
        quarter = self.plan({"area": area, "resolution": 1, "turn": -90})
        self.assertEqual((quarter["width"], quarter["height"]), (math.ceil(h), math.ceil(w)))
        self.assertEqual(quarter["filename"], "Field-7-orthophoto-area-1m-turned-90.zip")
        plain = self.dry({"area": area, "resolution": 1, "turn": 0})
        self.assertEqual((plain["filename"], plain["turn"]), ("Field-7-orthophoto-area-1m.zip", 0))

    def test_the_whole_orthophoto_turned_is_never_webodms_own_download_and_resamples_bilinear(self):
        p = self.dry({"turn": 12.5})
        self.assertFalse(p["unchanged"])
        self.assertTrue(p["full_size"])
        self.assertEqual(p["filename"], "Field-7-orthophoto-turned12.5.tif")
        self.assertEqual(p["resolution"], p["resolution_y"])
        self.assertEqual(self.plan({"turn": 12.5})["job"]["resampling"], "bilinear")
        # 212 px turned 12.5 degrees covers about 252 px a side
        self.assertTrue(250 <= p["width"] <= 255, p["width"])

    def test_a_turned_geotiff_holds_the_orthophoto_where_it_is_with_the_turn_in_its_georeferencing(self):
        from osgeo import gdal
        p, result = self.make({"turn": 30, "format": "gtiff-raw"})
        self.assertIn("file", result, result)
        ds = gdal.Open(result["file"])
        self.assertEqual((ds.RasterXSize, ds.RasterYSize, ds.RasterCount), (p["width"], p["height"], 4))
        for got, want in zip(ds.GetGeoTransform(), p["job"]["turned"]["gt"]):
            self.assertAlmostEqual(got, want, places=6)
        self.assertEqual(ds.GetRasterBand(4).GetColorInterpretation(), gdal.GCI_AlphaBand)
        from osgeo import osr
        srs = osr.SpatialReference(ds.GetProjection())
        srs.AutoIdentifyEPSG()
        self.assertEqual(srs.GetAuthorityCode(None), "32615")
        turned, north, count = self.compare(result["file"])
        self.assertGreater(count, 500)
        self.assertLess(turned, 12)
        self.assertGreater(north, turned * 2)
        # Outside the orthophoto (the turned box's corners) is transparent
        alpha = ds.GetRasterBand(4).ReadAsArray()
        self.assertEqual(alpha[0, 0], 0)

    def test_a_turned_png_has_the_turn_in_its_world_file(self):
        from osgeo import gdal
        p, result = self.make({"turn": -45, "format": "png", "background": "transparent", "scale": 2,
                               "area": self.rectangle(0.1, 0.1, 0.9, 0.9)})
        files = self.unzip(result)
        name = "Field-7-orthophoto-area-1m-turned-45"
        self.assertIn(name + ".pgw", files)
        with open(files[name + ".pgw"]) as f:
            terms = [float(v) for v in f.read().split()]
        gt = p["job"]["turned"]["gt"]
        # A world file: x scale, y skew, x skew, y scale, then the top left pixel's centre
        for got, want in zip(terms[:4], (gt[1], gt[4], gt[2], gt[5])):
            self.assertAlmostEqual(got, want, places=8)
        x, y = turned_centre(gt, 0, 0)
        self.assertAlmostEqual(terms[4], x, places=4)
        self.assertAlmostEqual(terms[5], y, places=4)
        ds = gdal.Open(files[name + ".png"])
        for got, want in zip(ds.GetGeoTransform(), gt):
            self.assertAlmostEqual(got, want, places=4)
        turned, north, count = self.compare(files[name + ".png"], step=3)
        self.assertGreater(count, 200)
        self.assertLess(turned, 20)
        self.assertGreater(north, turned * 2)

    def test_formats_and_crss_that_cant_hold_a_turn_refuse_it_with_a_sentence(self):
        for data, sentence in (
                ({"format": "kmz"}, "A KMZ can't be turned: export it north up or as GeoTIFF"),
                ({"epsg": 4326}, "A map in latitude and longitude can't be turned: choose a CRS in metres or feet")):
            res = self.post(dict(data, turn=10, dry_run=True))
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, data)
            self.assertEqual(res.json()["detail"], sentence)
        self.assertEqual(self.dry({"format": "kmz", "turn": 0})["filename"], "Field-7-orthophoto.kmz")

    def test_a_turn_that_isnt_degrees_from_minus_180_to_180_is_a_400(self):
        for turn in ("x", True, 180.5, -181, "nan", [30]):
            res = self.post({"turn": turn, "dry_run": True})
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, turn)
            self.assertEqual(res.json()["detail"], "Turn must be a number of degrees from -180 to 180")
        self.assertEqual(self.dry({"turn": "180"})["turn"], 180)
        self.assertEqual(self.dry({"turn": None})["turn"], 0)

    def test_a_turned_file_that_cant_be_made_is_an_error_and_keeps_nothing(self):
        from osgeo import gdal
        driver = mock.Mock()
        driver.Create.return_value = None
        with mock.patch.object(gdal, "GetDriverByName", return_value=driver):
            p, result = self.make({"turn": 30, "format": "gtiff-raw", "scale": 2})
        self.assertIn("The turned file couldn't be made", result.get("error", ""), result)
        self.assertFalse(os.path.exists(p["job"]["folder"]))


class TestTurnedRectangle(ExportTestCase):
    """Advanced Map Export of a rectangle turned on the 2D map (export.py's _rect with an angle): the image turned with
    it, the side on top when drawn on top, exactly its typed size; by quarter turns from it still exact, otherwise the
    rectangle cut from the box around it"""

    # Drawn from (0.2, 0.2): 40 m along its first side, 30 m down, turned 30 degrees counterclockwise on the map
    def rect(self, angle=30):
        return {"corner": self.lonlat(0.2, 0.2), "width": 40, "height": -30, "angle": angle}

    def data(self, angle=30, **more):
        return dict({"area": self.rectangle(0.2, 0.2, 0.6, 0.5), "rect": self.rect(angle), "resolution": 1}, **more)

    def expected_turn(self, angle):
        """The bearing from grid north of the rectangle's top side's up, worked out apart from export.py: the first
        side's end by a geodesic from the corner, both carried into UTM 15N"""
        import pyproj
        from osgeo import osr
        lon, lat = self.lonlat(0.2, 0.2)
        end_lon, end_lat, _back = pyproj.Geod(ellps="WGS84").fwd(lon, lat, 90 - angle, 40)
        utm, wgs = osr.SpatialReference(), osr.SpatialReference()
        utm.ImportFromEPSG(32615)
        wgs.ImportFromEPSG(4326)
        for srs in (utm, wgs):
            srs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        to = osr.CoordinateTransformation(wgs, utm)
        x0, y0, _z = to.TransformPoint(lon, lat)
        x1, y1, _z = to.TransformPoint(end_lon, end_lat)
        return math.degrees(math.atan2(-(y1 - y0), x1 - x0))

    def test_a_turned_rectangle_turns_the_image_with_it_from_its_corner_at_exactly_its_size(self):
        p = self.plan(self.data())
        want = self.expected_turn(30)
        # About -30 (up turned counterclockwise), less the grid's convergence of about two thirds of a degree here
        self.assertAlmostEqual(p["turn"], want, places=5)
        self.assertAlmostEqual(p["rect_turn"], want, places=5)
        self.assertTrue(-31 < want < -30.3, want)
        self.assertEqual((p["width"], p["height"]), (40, 30))
        self.assertEqual(p["ground"], [40, 30])
        gt = p["job"]["turned"]["gt"]
        x0, y0 = self.utm(0.2, 0.2)
        self.assertAlmostEqual(gt[0], x0, places=5)
        self.assertAlmostEqual(gt[3], y0, places=5)
        t = math.radians(want)
        for got, wanted in zip(gt[1:3] + gt[4:6], (math.cos(t), -math.sin(t), -math.sin(t), -math.cos(t))):
            self.assertAlmostEqual(got, wanted, places=7)
        self.assertEqual(p["filename"], "Field-7-orthophoto-area-1m-turned%g.zip" % p["turn"])
        dry = self.dry(self.data())
        self.assertAlmostEqual(dry["rect_turn"], want, places=5)
        self.assertAlmostEqual(dry["turn"], want, places=5)

    def test_a_rectangle_square_to_the_map_stays_square_to_the_grid_turned_by_its_quarter_turn(self):
        north = self.plan(self.data(0))
        self.assertEqual((north["turn"], north["rect_turn"]), (0, 0))
        self.assertIsNone(north["job"]["turned"])
        self.assertEqual((north["width"], north["height"]), (40, 30))
        for angle, turn, right in ((90, -90, (0, 1)), (180, 180, (-1, 0)), (270, 90, (0, -1)), (-90, 90, (0, -1))):
            p = self.plan(self.data(angle))
            self.assertEqual((p["turn"], p["rect_turn"]), (turn, turn), angle)
            self.assertEqual((p["width"], p["height"]), (40, 30), angle)
            gt = p["job"]["turned"]["gt"]
            self.assertAlmostEqual(gt[1], right[0], places=12)
            self.assertAlmostEqual(gt[4], right[1], places=12)
        # North Up for a rectangle turned a quarter: its box on the grid, exactly its size, the sides swapped
        sideways = self.plan(self.data(90, turn=0))
        self.assertIsNone(sideways["job"]["turned"])
        self.assertEqual((sideways["width"], sideways["height"]), (30, 40))

    def test_the_dial_quarter_turns_from_the_rectangle_keep_it_exact_and_other_angles_cut_it_from_a_larger_box(self):
        rt = self.plan(self.data())["rect_turn"]
        quarter = self.plan(self.data(turn=rt + 90))
        self.assertEqual((quarter["width"], quarter["height"]), (30, 40))
        # Typed as the dialog shows it, to a few decimals: still exact
        self.assertEqual((self.plan(self.data(turn=round(rt + 180, 3)))["width"]), 40)
        off = self.plan(self.data(turn=rt + 10))
        self.assertGreater(off["width"] * off["height"], 40 * 30 + 100)
        north = self.plan(self.data(turn=0))
        self.assertIsNone(north["job"]["turned"])
        self.assertGreater(north["width"], 40)
        self.assertEqual(north["filename"], "Field-7-orthophoto-area-1m.zip")
        # The rectangle is the cut either way: its corners the boundary
        self.assertIn("Polygon", north["job"]["boundary"])

    def test_where_a_turn_cant_be_a_turned_rectangle_exports_north_up_without_a_refusal(self):
        kmz = self.dry(self.data(format="kmz"))
        self.assertEqual(kmz["turn"], 0)
        self.assertEqual(kmz["filename"], "Field-7-orthophoto-area-1m.zip")
        degrees = self.dry(self.data(epsg=4326, resolution=0.00001))
        self.assertEqual(degrees["turn"], 0)
        self.assertIsNone(degrees["rect_turn"])
        # Asked for in so many degrees, it is refused as before
        res = self.post(self.data(format="kmz", turn=10, dry_run=True))
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_rectangles_angle_that_isnt_a_number_is_a_400_with_a_sentence(self):
        for angle in ("x", True, [30], {"a": 1}):
            res = self.post(self.data(angle, dry_run=True))
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, angle)
            self.assertEqual(res.json()["detail"], "The rectangle's angle must be a number of degrees")
        self.assertEqual(self.dry(self.data(None))["turn"], 0)

    def test_a_turned_rectangles_png_is_its_size_with_the_turn_in_its_world_file_and_the_orthophoto_in_place(self):
        from osgeo import gdal
        p, result = self.make(self.data(format="png", background="transparent", resolution=0.5))
        files = self.unzip(result)
        png = next(path for name, path in files.items() if name.endswith(".png"))
        pgw = next(path for name, path in files.items() if name.endswith(".pgw"))
        ds = gdal.Open(png)
        self.assertEqual((ds.RasterXSize, ds.RasterYSize), (80, 60))
        gt = p["job"]["turned"]["gt"]
        with open(pgw) as f:
            terms = [float(v) for v in f.read().split()]
        for got, want in zip(terms[:4], (gt[1], gt[4], gt[2], gt[5])):
            self.assertAlmostEqual(got, want, places=8)
        x, y = turned_centre(gt, 0, 0)
        self.assertAlmostEqual(terms[4], x, places=4)
        self.assertAlmostEqual(terms[5], y, places=4)
        turned, north, count = self.compare(png, step=2)
        self.assertGreater(count, 300)
        self.assertLess(turned, 20)
        self.assertGreater(north, turned * 2)


class TestExportArrowAndPreview(ExportTestCase):
    """Advanced Map Export's north arrow (drawn in an image's top right corner, turned with it) and preview
    (export.preview: a small PNG of the export as it will come out, in the web request, bounded)"""

    def arrow_pixels(self, data, turn=0):
        """The pixels the north arrow changed in a GeoTIFF (CAD): the same export without it compared"""
        from osgeo import gdal
        _p, plain = self.make(dict(data, turn=turn))
        _p, marked = self.make(dict(data, turn=turn, north_arrow=True))
        a, b = gdal.Open(plain["file"]).ReadAsArray(), gdal.Open(marked["file"]).ReadAsArray()
        return a, b, np.nonzero(np.any(a != b, axis=0))

    def test_the_north_arrow_is_drawn_in_the_top_right_corner_only(self):
        a, b, (rows, cols) = self.arrow_pixels({"format": "gtiff-cad", "scale": 2})
        height, width = a.shape[1:]
        # About 8% of the shorter side, 16 px at least, a third of that from the corner
        size = max(16, round(min(width, height) * 0.08))
        self.assertGreater(len(rows), 20)
        self.assertLessEqual(rows.max(), size * 1.3 + size + 1)
        self.assertGreaterEqual(cols.min(), width - size * 1.3 - size - 1)
        # Black and white in it
        changed = b[:, rows, cols]
        self.assertTrue((changed.max(axis=0) < 40).any() and (changed.min(axis=0) > 215).any())

    def test_the_north_arrow_turns_with_the_image(self):
        def kite(turn):
            # The black pixels' middle against the arrow's box's middle: the kite lies on its south side
            _a, b, (rows, cols) = self.arrow_pixels({"format": "gtiff-cad", "scale": 2}, turn)
            black = b[:3, rows, cols].max(axis=0) < 40
            return cols[black].mean() - (cols.min() + cols.max()) / 2.0, rows[black].mean() - (rows.min() + rows.max()) / 2.0
        dx, dy = kite(0)
        self.assertGreater(dy, abs(dx))
        dx, dy = kite(90)
        # North to the left: the kite's south to the right
        self.assertGreater(dx, abs(dy))

    def test_the_north_arrow_is_in_pngs_transparent_too_but_never_in_values(self):
        from osgeo import gdal

        def corner(arrow):
            # A triangle in the bottom left: the top right corner is outside it, transparent
            triangle = self.polygon((0.1, 0.9), (0.1, 0.2), (0.8, 0.9))
            _p, result = self.make({"format": "png", "background": "transparent", "scale": 2, "north_arrow": arrow,
                                    "area": triangle})
            png = next(path for name, path in self.unzip(result).items() if name.endswith(".png"))
            ds = gdal.Open(png)
            size = max(16, round(min(ds.RasterXSize, ds.RasterYSize) * 0.08))
            return ds.GetRasterBand(4).ReadAsArray()[:size * 2, ds.RasterXSize - size * 2:]
        self.assertEqual(corner(False).max(), 0)
        # The arrow is opaque there
        self.assertEqual(corner(True).max(), 255)
        for data in ({"format": "gtiff-raw"}, {"format": "kmz"}):
            self.assertFalse(self.plan(dict(data, north_arrow=True))["job"]["north_arrow"], data)
        self.assertTrue(self.plan({"format": "jpg", "north_arrow": True})["job"]["north_arrow"])
        res = self.post({"north_arrow": "yes", "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.json()["detail"], "North Arrow must be true or false")

    def preview(self, data, client=None):
        res = self.post(dict(data, preview=True), client)
        return res

    def as_tiff(self, png, p):
        """A preview's PNG as a GeoTIFF on its grid (export._preview_grid), to compare with the orthophoto"""
        from osgeo import gdal
        from PIL import Image
        rgba = np.asarray(Image.open(io.BytesIO(png)).convert("RGBA"))
        grid = export._preview_grid(p["job"].get("parts") or [p["job"]])
        path = os.path.join(self.tmp, "preview.tif")
        ds = gdal.GetDriverByName("GTiff").Create(path, rgba.shape[1], rgba.shape[0], 4, gdal.GDT_Byte)
        ds.SetGeoTransform(grid["gt"])
        for i in range(4):
            ds.GetRasterBand(i + 1).WriteArray(rgba[:, :, i])
        ds = None
        return path

    def test_a_preview_is_a_small_png_of_the_export_turned_or_not(self):
        from PIL import Image
        for turn in (0, 30):
            data = {"turn": turn, "format": "png", "scale": 2}
            res = self.preview(data)
            self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:200])
            self.assertEqual(res["Content-Type"], "image/png")
            self.assertEqual(res["Cache-Control"], "no-store")
            img = Image.open(io.BytesIO(res.content))
            self.assertEqual(max(img.size), export.PREVIEW_SIZE)
            turned, north, count = self.compare(self.as_tiff(res.content, self.plan(data)), step=4)
            self.assertGreater(count, 300)
            self.assertLess(turned, 20, turn)
            if turn:
                self.assertGreater(north, turned * 2)
        self.assertEqual([n for n in os.listdir(self.tmp) if n.startswith("tweakui-preview")], [])

    def test_a_preview_has_the_north_arrow_when_the_export_will(self):
        from PIL import Image
        plain = np.asarray(Image.open(io.BytesIO(self.preview({"format": "png"}).content)))
        marked = np.asarray(Image.open(io.BytesIO(self.preview({"format": "png", "north_arrow": True}).content)))
        rows, cols = np.nonzero(np.any(plain != marked, axis=2))
        self.assertGreater(len(rows), 10)
        self.assertLess(rows.max(), 60)
        self.assertGreater(cols.min(), marked.shape[1] - 60)
        raw = np.asarray(Image.open(io.BytesIO(self.preview({"format": "gtiff-raw", "north_arrow": True}).content)))
        self.assertTrue(np.array_equal(raw, plain))

    def test_no_preview_is_a_204_without_red_green_and_blue_or_on_a_large_layer_without_overviews(self):
        with mock.patch.object(export, "_rgb_bands", return_value=None):
            self.assertEqual(self.preview({"format": "gtiff-raw"}).status_code, status.HTTP_204_NO_CONTENT)
        # The fixture has no overviews: as a large layer, a preview 13 times coarser (16 px of 212) would read it whole
        with mock.patch.object(export, "PREVIEW_PLAIN", 100), mock.patch.object(export, "PREVIEW_SIZE", 16):
            self.assertEqual(self.preview({"format": "png"}).status_code, status.HTTP_204_NO_CONTENT)
            # A small area's preview is near full size: read anyway
            self.assertEqual(self.preview({"area": self.rectangle(0.4, 0.4, 0.5, 0.5)}).status_code, status.HTTP_200_OK)
        # A refused export is refused as its dry run is
        self.assertEqual(self.preview({"format": "kmz", "turn": 5}).status_code, status.HTTP_400_BAD_REQUEST)

    def test_a_hung_gdalwarp_is_stopped_at_the_previews_deadline_and_its_folder_removed(self):
        folder, log = self.fake_tools(gdalwarp="echo $$ > PIDFILE; exec sleep 60",
                                      gdal_translate='exec %s "$@"' % shutil.which("gdal_translate"))
        started = time.time()
        with mock.patch.object(export, "PREVIEW_DEADLINE", 1):
            res = self.preview({"format": "png", "scale": 2})
        self.assertEqual(res.status_code, status.HTTP_204_NO_CONTENT)
        self.assertLess(time.time() - started, 8)
        self.assertGone(os.path.join(folder, "pid"))
        self.assertIn("gdalwarp", self.ran(log))
        self.assertEqual([n for n in os.listdir(self.tmp) if n.startswith("tweakui-preview")], [])

    def test_an_unexpected_failure_or_a_full_disk_is_a_204_with_its_folder_removed(self):
        for error in (RuntimeError("broken"), OSError(errno.ENOSPC, "No space left on device")):
            with mock.patch("numpy.clip", side_effect=error):
                self.assertEqual(self.preview({"format": "png", "scale": 2}).status_code, status.HTTP_204_NO_CONTENT)
            self.assertEqual([n for n in os.listdir(self.tmp) if n.startswith("tweakui-preview")], [])


class TestOrthophotoExportSeveral(ExportTestCase):
    """Advanced Map Export, several tasks in one export (export.plan_many, api.ExportManyView): one CRS and
    one pixel grid, the first task's; a task the area misses listed, not exported. Beside WebODM's fixture (Field 7):
    Field 8, the fixture moved 30 m east at 0.3 m; Field 9, the fixture in Web Mercator; Far, 10 km away"""

    def setUp(self):
        super().setUp()
        from osgeo import gdal
        def moved(east, res=None):
            def write(path):
                bounds = [self.gt[0] + east, self.gt[3], self.gt[0] + east + 106, self.gt[3] - 106]
                vrt = gdal.Translate("", self.raster, format="VRT", outputBounds=bounds)
                return gdal.Warp(path, vrt, xRes=res, yRes=res, resampleAlg="average") if res else gdal.Translate(path, vrt)
            return write
        self.second = self.task_from("Field 8", moved(30, 0.3))
        self.mercator = self.task_from("Field 9", lambda path: gdal.Warp(path, self.raster, dstSRS="EPSG:3857"))
        self.far = self.task_from("Far", moved(10000))
        self.many = "/api/plugins/tweakui/export/%s" % self.project.id

    def task_from(self, name, write):
        task = Task.objects.create(project=self.project, name=name, available_assets=["orthophoto.tif"])
        path = task.assets_path("odm_orthophoto", "odm_orthophoto.tif")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        ds = write(path)
        self.assertIsNotNone(ds, name)
        ds = None  # written when closed
        self.addCleanup(shutil.rmtree, task.task_path(), True)
        return task

    def plan_many(self, tasks, data):
        return export.plan_many(self.project, [Task.objects.get(pk=t.pk) for t in tasks], data)

    def post_many(self, data, client=None):
        return (client or self.client).post(self.many, json.dumps(data), content_type="application/json")

    def assertOnGrid(self, te, tr, origin):
        for offset in ((te[0] - origin[0]) / tr[0], (origin[1] - te[3]) / tr[1]):
            self.assertAlmostEqual(offset, round(offset), places=5)

    def test_several_tasks_share_the_first_tasks_crs_resolution_and_pixel_grid(self):
        area = self.rectangle(0.1, 0.1, 0.9, 0.9)
        p = self.plan_many([self.task, self.second, self.mercator], {"area": area, "scale": 2})
        self.assertEqual([part["task"] for part in p["parts"]], [str(self.task.id), str(self.second.id), str(self.mercator.id)])
        first = p["job"]["parts"][0]
        for part in p["job"]["parts"]:
            self.assertEqual(part["tr"], first["tr"])
            self.assertEqual(part["srs"], first["srs"])
            self.assertOnGrid(part["te"], part["tr"], (self.gt[0], self.gt[3]))
        # Field 8 is coarser (0.3 m): at 1 m it is averaged, as the others
        self.assertEqual({part["resampling"] for part in p["job"]["parts"]}, {"average"})
        self.assertEqual([part["crs"]["epsg"] for part in p["parts"]], [32615, 32615, 32615])
        self.assertEqual(p["filename"], "Export-test-orthophoto-area-1m.zip")
        self.assertEqual(p["estimated_bytes"], sum(part["estimated_bytes"] for part in p["parts"]))
        self.assertEqual(p["missed"], [])

    def test_a_task_the_area_misses_is_listed_and_left_out_and_none_inside_is_a_refusal(self):
        p = self.plan_many([self.task, self.far], {"area": self.rectangle(0.2, 0.2, 0.6, 0.6)})
        self.assertEqual([part["task"] for part in p["parts"]], [str(self.task.id)])
        self.assertEqual(p["missed"], [{"task": "Far", "layer": "orthophoto", "reason": "The area is outside the orthophoto"}])
        res = self.post_many({"tasks": [str(self.far.id)], "area": self.rectangle(0.2, 0.2, 0.6, 0.6), "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.json()["detail"], "The area is outside every task's orthophoto")

    def test_a_refusal_names_its_task_and_two_tasks_of_one_name_get_numbered_files(self):
        with mock.patch.object(export, "JPEG_LIMIT", 100):
            res = self.post_many({"tasks": [str(self.second.id), str(self.task.id)], "format": "jpg", "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(res.json()["detail"].startswith("Field 8: "), res.json())
        Task.objects.filter(pk=self.second.pk).update(name="Field 7")
        p = self.plan_many([self.task, self.second], {"scale": 4})
        self.assertEqual([part["filename"] for part in p["parts"]], ["Field-7-orthophoto-2m.tif", "Field-7-orthophoto-2m-2.tif"])

    def test_the_api_checks_every_task_and_the_setting(self):
        res = self.post_many({"tasks": [str(self.task.id), str(self.second.id)], "scale": 4, "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:300])
        self.assertEqual(len(res.json()["parts"]), 2)
        self.assertNotIn("job", res.json())
        self.assertEqual(self.post_many({"tasks": "x"}).json()["detail"], "tasks must be a list of task ids")
        self.assertEqual(self.post_many({"tasks": []}).json()["detail"], "Choose at least one task")
        other = Project.objects.create(owner=User.objects.get(username="testuser2"), name="Theirs")
        theirs = Task.objects.create(project=other, name="Theirs")
        self.assertEqual(self.post_many({"tasks": [str(self.task.id), str(theirs.id)]}).status_code, status.HTTP_404_NOT_FOUND)
        mine = Project.objects.create(owner=self.user, name="Mine too")
        elsewhere = Task.objects.create(project=mine, name="Elsewhere")
        self.assertEqual(self.post_many({"tasks": [str(elsewhere.id)]}).status_code, status.HTTP_404_NOT_FOUND)
        self.patch({"ortho_export": False})
        self.assertEqual(self.post_many({"tasks": [str(self.task.id)]}).status_code, status.HTTP_403_FORBIDDEN)

    def test_an_export_of_several_tasks_starts_one_job(self):
        with mock.patch("app.plugins.worker.run_function_async") as run:
            run.return_value.task_id = "job-2"
            res = self.post_many({"tasks": [str(self.task.id), str(self.second.id)], "scale": 4, "format": "png"})
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:300])
        self.assertEqual(res.json()["celery_task_id"], "job-2")
        self.assertEqual(res.json()["filename"], "Export-test-orthophoto-2m.zip")
        job = run.call_args[0][1]
        self.assertEqual(len(job["parts"]), 2)
        self.assertGreater(res.json()["deadline"], job["deadline"])

    def test_the_job_makes_each_tasks_file_on_one_grid_with_the_boundary_and_what_wasnt_exported(self):
        from osgeo import gdal
        p = self.plan_many([self.task, self.second, self.far], {"area": self.rectangle(0.1, 0.1, 0.9, 0.9), "scale": 2})
        result = export.make(p["job"])
        self.assertIn("file", result, result)
        files = self.unzip(result)
        self.assertEqual(sorted(files), ["Field-7-orthophoto-area-1m.tif", "Field-8-orthophoto-area-1m.tif",
                                         "boundary.dxf", "boundary.geojson", "not-exported.txt"])
        a, b = (gdal.Open(files[n]).GetGeoTransform() for n in ("Field-7-orthophoto-area-1m.tif", "Field-8-orthophoto-area-1m.tif"))
        self.assertAlmostEqual(a[1], b[1])
        for offset in ((b[0] - a[0]) / a[1], (a[3] - b[3]) / a[1]):
            self.assertAlmostEqual(offset, round(offset), places=5)
        with open(files["not-exported.txt"]) as f:
            self.assertEqual(f.read(), "Not exported:\n- Far: The area is outside the orthophoto\n")
        self.assertEqual(os.listdir(p["job"]["folder"]), ["Export-test-orthophoto-area-1m.zip"])

    def test_a_failure_in_the_second_task_names_it_and_keeps_nothing(self):
        self.fake_tools(gdalwarp='case "$PWD" in */part-2) echo "ERROR 1: broke" >&2; exit 1;; esac; exec %s "$@"'
                        % shutil.which("gdalwarp"))
        p = self.plan_many([self.task, self.second], {"scale": 2})
        self.assertEqual(export.make(p["job"]), {"error": "Field 8: The export failed: gdalwarp failed (exit code 1): ERROR 1: broke"})
        self.assertFalse(os.path.exists(p["job"]["folder"]))


    def test_several_tasks_share_a_turned_rectangles_grid_and_answer_its_turn(self):
        rect = {"corner": self.lonlat(0.2, 0.2), "width": 60, "height": -40, "angle": 20}
        p = self.plan_many([self.task, self.second], {"area": self.rectangle(0.2, 0.2, 0.9, 0.6), "rect": rect,
                                                      "resolution": 1, "format": "gtiff-raw"})
        a, b = (part["turned"] for part in p["job"]["parts"])
        self.assertEqual(a, b)
        self.assertEqual((a["width"], a["height"]), (60, 40))
        self.assertAlmostEqual(p["turn"], p["rect_turn"], places=9)
        self.assertTrue(-21 < p["turn"] < -20, p["turn"])
        self.assertIn("turn", export.summary_many(p))

    def test_several_tasks_turned_share_one_turned_grid(self):
        from osgeo import gdal
        area = self.rectangle(0.1, 0.1, 0.9, 0.9)
        p = self.plan_many([self.task, self.second], {"area": area, "resolution": 1, "turn": 30, "format": "gtiff-raw"})
        a, b = (part["turned"]["gt"] for part in p["job"]["parts"])
        self.assertEqual(a[1:3] + a[4:6], b[1:3] + b[4:6])
        # Field 8's corner a whole number of pixels from Field 7's along the turned right and down
        t = math.radians(30)
        dx, dy = b[0] - a[0], b[3] - a[3]
        for offset in (dx * math.cos(t) - dy * math.sin(t), dx * math.sin(t) + dy * math.cos(t)):
            self.assertAlmostEqual(offset, round(offset), places=5)
        self.assertEqual([part["filename"] for part in p["parts"]],
                         ["Field-7-orthophoto-area-1m-turned30.zip", "Field-8-orthophoto-area-1m-turned30.zip"])
        result = export.make(p["job"])
        files = self.unzip(result)
        got = gdal.Open(files["Field-8-orthophoto-area-1m-turned30.tif"]).GetGeoTransform()
        for x, y in zip(got, b):
            self.assertAlmostEqual(x, y, places=6)

    def test_a_preview_of_several_tasks_lays_them_on_one_grid(self):
        from PIL import Image
        res = self.post_many({"tasks": [str(self.task.id), str(self.second.id)], "scale": 2, "format": "png",
                              "preview": True})
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:200])
        img = np.asarray(Image.open(io.BytesIO(res.content)).convert("RGBA"))
        # Field 8 reaches 30 m past Field 7's east edge: 136 x 106 m
        self.assertEqual(img.shape[1], export.PREVIEW_SIZE)
        self.assertAlmostEqual(img.shape[0] / img.shape[1], 106 / 136.0, delta=0.02)
        # Field 8's part of it (the right) is there too
        self.assertGreater((img[:, -20:, 3] > 0).mean(), 0.3)

    def test_a_turned_refusal_names_its_task_and_layer(self):
        res = self.post_many({"tasks": [str(self.task.id)], "format": "kmz", "turn": 30, "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.json()["detail"], "Field 7: A KMZ can't be turned: export it north up or as GeoTIFF")

    # The release review of 1.2.0

    def test_the_zips_boundary_is_the_drawn_area_not_the_first_tasks_crop(self):
        area = self.rectangle(0.1, 0.1, 0.9, 0.9)
        self.set_crop(self.rectangle(0.0, 0.0, 0.5, 0.5))
        p = self.plan_many([self.task, self.second], {"area": area, "scale": 2})
        from osgeo import ogr
        boundary = ogr.CreateGeometryFromJson(p["job"]["boundary"])
        self.assertAlmostEqual(boundary.GetArea(), ogr.CreateGeometryFromJson(json.dumps(area)).GetArea(), places=12)

    def test_more_than_twenty_task_ids_are_refused_before_any_is_looked_up(self):
        import uuid
        ids = [str(uuid.uuid4()) for _ in range(export.MAX_TASKS + 1)]
        with CaptureQueriesContext(connection) as queries:
            res = self.post_many({"tasks": ids, "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("At most %d tasks" % export.MAX_TASKS, res.json()["detail"])
        self.assertFalse([q for q in queries.captured_queries if "app_task" in q["sql"]])


class TestMapExportLayers(ExportTestCase):
    """Advanced Map Export's layers: Field 7's Surface Model (a gradient of elevations on the orthophoto's extent at
    twice its pixel size, a nodata corner) and Plant Health (VARI on its red, green and blue); WebODM's own raster
    export paints them"""

    def setUp(self):
        super().setUp()
        from osgeo import gdal
        Task.objects.filter(pk=self.task.pk).update(
            available_assets=["orthophoto.tif", "dsm.tif"],
            orthophoto_bands=[{"name": "red", "description": "red"}, {"name": "green", "description": "green"},
                              {"name": "blue", "description": "blue"}, {"name": "alpha", "description": None}])
        self.dsm = self.task.assets_path("odm_dem", "dsm.tif")
        os.makedirs(os.path.dirname(self.dsm), exist_ok=True)
        size = 106
        ds = gdal.GetDriverByName("GTiff").Create(self.dsm, size, size, 1, gdal.GDT_Float32)
        ds.SetGeoTransform((self.gt[0], self.gt[1] * 2, 0, self.gt[3], 0, self.gt[5] * 2))
        ds.SetProjection(gdal.Open(self.raster).GetProjection())
        rows, cols = np.mgrid[0:size, 0:size]
        self.z = (200 + cols * 0.1 + rows * 0.05).astype(np.float32)
        self.z[:10, :10] = -9999
        band = ds.GetRasterBand(1)
        band.SetNoDataValue(-9999)
        band.WriteArray(self.z)
        ds = None

    def read(self, path, band=1):
        from osgeo import gdal
        ds = gdal.Open(path)
        self.assertIsNotNone(ds, path)
        return ds, ds.GetRasterBand(band).ReadAsArray()

    def test_get_lists_the_layers_with_their_formats_and_webodms_starting_colours(self):
        res = self.client.get(self.url).json()
        layers = {layer["id"]: layer for layer in res["layers"]}
        self.assertEqual(list(layers), ["orthophoto", "dsm", "plant"])
        self.assertEqual(layers["dsm"]["name"], "Surface Model")
        self.assertAlmostEqual(layers["dsm"]["resolution"], abs(self.gt[1]) * 2)
        self.assertEqual(layers["dsm"]["formats"], ["gtiff-raw", "asc", "xyz", "gtiff-cad", "jpg", "png", "kmz"])
        self.assertEqual(layers["dsm"]["defaults"], {"color_map": "viridis", "hillshade": 6})
        self.assertIn("viridis", [c["id"] for c in layers["dsm"]["color_maps"]])
        self.assertEqual(layers["plant"]["name"], "Plant Health")
        self.assertEqual(layers["plant"]["defaults"], {"formula": "VARI", "bands": "auto", "color_map": "rdylgn"})
        ids = [f["id"] for f in layers["plant"]["formulas"]]
        self.assertIn("VARI", ids)
        self.assertNotIn("NDVI", ids)
        # Only the colour maps WebODM's export can paint with
        self.assertNotIn("discrete_ndvi", [c["id"] for c in layers["plant"]["color_maps"]])

    def test_a_thermal_task_names_plant_health_thermal_and_starts_in_celsius(self):
        Task.objects.filter(pk=self.task.pk).update(orthophoto_bands=[{"name": "gray", "description": "lwir"},
                                                                      {"name": "alpha", "description": None}])
        task = Task.objects.get(pk=self.task.pk)
        self.assertTrue(export.thermal(task))
        self.assertEqual(export.default_paint(task, "plant"), {"formula": "Celsius", "bands": "L", "color_map": "magma"})

    def test_the_whole_surface_model_unchanged_is_webodms_own_download(self):
        res = self.post({"layer": "dsm", "format": "gtiff-raw"})
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:300])
        self.assertEqual(res.json()["url"], "/api/projects/%s/tasks/%s/download/dsm.tif" % (self.project.id, self.task.id))
        self.assertEqual(res.json()["filename"], "Field-7-dsm.tif")

    def test_an_areas_elevations_keep_their_values_nodata_and_unit(self):
        p, result = self.make({"layer": "dsm", "format": "gtiff-raw", "area": self.rectangle(0, 0, 0.5, 0.5)})
        self.assertEqual(p["filename"], "Field-7-dsm-area.zip")
        files = self.unzip(result)
        ds, out = self.read(files["Field-7-dsm-area.tif"])
        band = ds.GetRasterBand(1)
        self.assertEqual(band.DataType, 6)  # Float32
        self.assertEqual(band.GetNoDataValue(), -9999)
        self.assertEqual(band.GetUnitType(), "metre")
        gt = ds.GetGeoTransform()
        # Full size on the Surface Model's own grid: each pixel is the source's
        col0 = round((gt[0] - self.gt[0]) / (self.gt[1] * 2))
        row0 = round((gt[3] - self.gt[3]) / (self.gt[5] * 2))
        source = self.z[row0:row0 + out.shape[0], col0:col0 + out.shape[1]]
        inside = (out != -9999) & (source != -9999)
        self.assertGreater(inside.sum(), 100)
        self.assertTrue(np.allclose(out[inside], source[inside]))
        # The nodata corner stays nodata
        self.assertEqual(out[0, 0], -9999)
        self.assertIn("boundary.dxf", files)

    def test_a_turned_surface_model_keeps_its_elevations_where_they_are(self):
        p, result = self.make({"layer": "dsm", "format": "gtiff-raw", "turn": 30})
        self.assertEqual(p["filename"], "Field-7-dsm-turned30.tif")
        ds, out = self.read(result["file"])
        self.assertEqual(ds.GetRasterBand(1).GetNoDataValue(), -9999)
        gt = ds.GetGeoTransform()
        checked = 0
        for row in range(0, out.shape[0], 3):
            for col in range(0, out.shape[1], 3):
                x, y = turned_centre(gt, col, row)
                # The source's continuous pixel position (its pixels' centres at i + 0.5): the gradient is linear, so
                # bilinear resampling gives it exactly away from the edges and the nodata corner (gdalwarp, left to
                # take the scale from a turned pixel's wider box, would blur it by about 0.01)
                sc, sr = (x - self.gt[0]) / (self.gt[1] * 2), (y - self.gt[3]) / (self.gt[5] * 2)
                if 2 <= sc <= 104 and 2 <= sr <= 104 and (sc > 12 or sr > 12):
                    self.assertAlmostEqual(float(out[row, col]), 200 + 0.1 * (sc - 0.5) + 0.05 * (sr - 0.5), places=3)
                    checked += 1
                elif not (-1 <= sc <= 107 and -1 <= sr <= 107):
                    self.assertEqual(out[row, col], -9999)
        self.assertGreater(checked, 500)

    def test_a_turned_painted_surface_model_is_turned_and_an_ascii_grid_or_xyz_refuses_a_turn(self):
        p, result = self.make({"layer": "dsm", "format": "png", "background": "transparent", "turn": 60})
        files = self.unzip(result)
        ds, alpha = self.read(files["Field-7-dsm-turned60.png"], band=4)
        for got, want in zip(ds.GetGeoTransform(), p["job"]["turned"]["gt"]):
            self.assertAlmostEqual(got, want, places=4)
        gt = ds.GetGeoTransform()
        # Painted where it is: the opaque pixels centred on the Surface Model's centre (WebODM's export, given the
        # turned grid itself, moved them about 15 px), the turned box's corners past its edge transparent
        x, y = self.gt[0] + 106 * self.gt[1], self.gt[3] + 106 * self.gt[5]
        dx, dy = x - gt[0], y - gt[3]
        det = gt[1] * gt[5] - gt[2] * gt[4]
        col, row = (dx * gt[5] - dy * gt[2]) / det, (dy * gt[1] - dx * gt[4]) / det
        rows, cols = np.nonzero(alpha == 255)
        self.assertLess(abs(cols.mean() - col), 3, (cols.mean(), col))
        self.assertLess(abs(rows.mean() - row), 3, (rows.mean(), row))
        self.assertEqual(alpha[round(row), round(col)], 255)
        n = alpha.shape[0] - 1
        self.assertEqual([alpha[0, 0], alpha[0, n], alpha[n, 0], alpha[n, n]], [0, 0, 0, 0])
        for fmt, sentence in (("asc", "An ASCII Grid can't be turned"), ("xyz", "XYZ points can't be turned")):
            res = self.post({"layer": "dsm", "format": fmt, "turn": 5, "dry_run": True})
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertEqual(res.json()["detail"], sentence + ": export it north up or as GeoTIFF")

    def test_a_preview_of_the_surface_model_is_painted_even_for_its_values(self):
        from PIL import Image
        for fmt in ("gtiff-raw", "png"):
            res = self.post({"layer": "dsm", "format": fmt, "turn": 20, "preview": True})
            self.assertEqual(res.status_code, status.HTTP_200_OK, res.content[:200])
            img = np.asarray(Image.open(io.BytesIO(res.content)).convert("RGBA")).astype(float)
            opaque = img[:, :, 3] == 255
            self.assertGreater(opaque.mean(), 0.3)
            # Coloured (Viridis), not grey
            self.assertGreater(np.abs(img[:, :, 0] - img[:, :, 2])[opaque].mean(), 20, fmt)

    def test_in_a_crs_in_feet_the_elevations_are_in_feet(self):
        p, result = self.make({"layer": "dsm", "format": "gtiff-raw", "epsg": 2232, "scale": 2})
        self.assertEqual(p["z_units"], "ftUS")
        ds, out = self.read(result["file"])
        self.assertEqual(ds.GetRasterBand(1).GetUnitType(), "US survey foot")
        valid = out[out != -9999]
        source = self.z[self.z != -9999]
        self.assertAlmostEqual(float(np.median(valid)) / float(np.median(source)), 3937 / 1200.0, places=2)

    def test_an_ascii_grid_is_zipped_with_its_prj_and_holds_the_elevations(self):
        p, result = self.make({"layer": "dsm", "format": "asc", "scale": 2})
        self.assertEqual(p["filename"], "Field-7-dsm-%s.zip" % export.resolution_label(p["resolution"], "m"))
        files = self.unzip(result)
        name = p["filename"][:-4]
        self.assertIn(name + ".prj", files)
        with open(files[name + ".asc"]) as f:
            header = dict(next(f).split() for _ in range(6))
        self.assertEqual(int(header["ncols"]), 53)
        self.assertAlmostEqual(float(header["cellsize"]), abs(self.gt[1]) * 4, places=6)
        self.assertEqual(float(header["NODATA_value"]), -9999)

    def test_xyz_points_are_one_line_per_pixel_with_a_value_at_its_centre(self):
        p, result = self.make({"layer": "dsm", "format": "xyz"})
        files = self.unzip(result)
        name = p["filename"][:-4]
        points = np.loadtxt(files[name + ".xyz"])
        self.assertEqual(len(points), int((self.z != -9999).sum()))
        # The first line: the first row's first pixel with a value (column 10), at its centre
        x, y, z = points[0]
        self.assertAlmostEqual(x, self.gt[0] + (10 + 0.5) * self.gt[1] * 2, places=2)
        self.assertAlmostEqual(y, self.gt[3] + 0.5 * self.gt[5] * 2, places=2)
        self.assertAlmostEqual(z, float(self.z[0, 10]), places=3)
        self.assertIn(name + ".prj", files)

    def test_a_painted_surface_model_is_coloured_with_the_hillshade_and_white_outside(self):
        def colours(hillshade):
            _p, result = self.make({"layer": "dsm", "format": "gtiff-cad", "hillshade": hillshade,
                                    "rescale": [200, 220], "color_map": "viridis"})
            ds = gdal_open(result["file"])
            self.assertEqual(ds.RasterCount, 3)
            return np.dstack([ds.GetRasterBand(i).ReadAsArray() for i in (1, 2, 3)])
        flat, shaded = colours(0), colours(18)
        # The nodata corner is the white background; the rest viridis' colours, not white
        self.assertEqual(flat[0, 0].tolist(), [255, 255, 255])
        self.assertNotEqual(flat[50, 50].tolist(), [255, 255, 255])
        self.assertFalse(np.array_equal(flat[20:, 20:], shaded[20:, 20:]))

    def test_plant_healths_raw_values_are_vari_on_the_orthophotos_pixels(self):
        from osgeo import gdal
        p, result = self.make({"layer": "plant", "format": "gtiff-raw", "area": self.rectangle(0.2, 0.2, 0.8, 0.8)})
        self.assertEqual(p["filename"], "Field-7-plant-VARI-area.zip")
        files = self.unzip(result)
        ds, out = self.read(files["Field-7-plant-VARI-area.tif"])
        self.assertEqual(ds.RasterCount, 1)
        gt = ds.GetGeoTransform()
        col0, row0 = round((gt[0] - self.gt[0]) / self.gt[1]), round((gt[3] - self.gt[3]) / self.gt[5])
        src = gdal.Open(self.raster)
        r, g, b, a = (src.GetRasterBand(i).ReadAsArray(col0, row0, out.shape[1], out.shape[0]).astype(np.float64)
                      for i in (1, 2, 3, 4))
        with np.errstate(divide="ignore", invalid="ignore"):
            vari = (g - r) / (g + r - b)
        ok = (out != -9999) & (a > 0) & np.isfinite(vari)
        self.assertGreater(ok.sum(), 100)
        self.assertTrue(np.allclose(out[ok], vari[ok], atol=1e-4))

    def test_plant_health_as_a_png_is_painted_and_zipped_with_its_world_file(self):
        p, result = self.make({"layer": "plant", "format": "png", "scale": 2})
        files = self.unzip(result)
        name = p["filename"][:-4]
        self.assertTrue({name + ".png", name + ".pgw", name + ".prj"} <= set(files))
        self.assertEqual(gdal_open(files[name + ".png"]).RasterCount, 3)

    def test_several_layers_are_one_zip_each_at_its_own_resolution(self):
        p = export.plan_many(self.project, [Task.objects.get(pk=self.task.pk)], {
            "scale": 2, "layers": [{"layer": "orthophoto", "format": "gtiff-raw"}, {"layer": "dsm", "format": "gtiff-raw"}]})
        self.assertEqual(p["filename"], "Field-7-export-%s.zip" % export.resolution_label(abs(self.gt[1]) * 2, "m"))
        res = {part["layer"]: part["resolution"] for part in p["parts"]}
        self.assertAlmostEqual(res["orthophoto"], abs(self.gt[1]) * 2)
        self.assertAlmostEqual(res["dsm"], abs(self.gt[1]) * 4)
        files = self.unzip(export.make(p["job"]))
        self.assertEqual(sorted(n for n in files if n.endswith(".tif")),
                         sorted(part["filename"] for part in p["parts"]))

    def test_with_several_layers_a_resolution_finer_than_a_layers_own_is_its_own(self):
        p = export.plan_many(self.project, [Task.objects.get(pk=self.task.pk)], {
            "resolution": abs(self.gt[1]), "layers": [{"layer": "orthophoto"}, {"layer": "dsm"}]})
        res = {part["layer"]: part["resolution"] for part in p["parts"]}
        self.assertAlmostEqual(res["dsm"], abs(self.gt[1]) * 2)
        # Alone, the Surface Model refuses it
        with self.assertRaises(export.ExportError):
            export.plan(Task.objects.get(pk=self.task.pk), {"layer": "dsm", "resolution": abs(self.gt[1])})

    def test_a_layer_a_task_lacks_is_listed_and_alone_it_is_a_404(self):
        p = export.plan_many(self.project, [Task.objects.get(pk=self.task.pk)], {
            "layers": [{"layer": "orthophoto", "format": "gtiff-cad"}, {"layer": "dtm", "format": "gtiff-raw"}]})
        self.assertEqual(p["missed"], [{"task": "Field 7", "layer": "dtm", "reason": "This task has no Terrain Model"}])
        files = self.unzip(export.make(p["job"]))
        with open(files["not-exported.txt"]) as f:
            self.assertIn("Field 7: This task has no Terrain Model", f.read())
        res = self.post({"layer": "dtm", "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(res.json()["detail"], "This task has no Terrain Model")

    def test_an_area_with_no_elevations_is_refused_alone_and_listed_among_layers(self):
        corner = self.rectangle(0.01, 0.01, 0.08, 0.08)
        res = self.post({"layer": "dsm", "area": corner, "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.json()["detail"], "The area has no elevations in the Surface Model")
        p = export.plan_many(self.project, [Task.objects.get(pk=self.task.pk)], {
            "area": corner, "layers": [{"layer": "orthophoto"}, {"layer": "dsm"}]})
        self.assertEqual([part["layer"] for part in p["parts"]], ["orthophoto"])
        self.assertEqual(p["missed"][0]["reason"], "The area has no elevations in the Surface Model")

    def test_xyz_points_above_the_limit_are_refused(self):
        with mock.patch.object(export, "XYZ_LIMIT", 1000):
            res = self.post({"layer": "dsm", "format": "xyz", "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn("too many points for XYZ", res.json()["detail"])

    def test_an_unknown_colour_map_or_a_formula_the_bands_cant_make_is_refused(self):
        res = self.post({"layer": "dsm", "format": "png", "color_map": "nosuch", "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(res.json()["detail"], "Unknown colour map: nosuch")
        res = self.post({"layer": "plant", "formula": "NDVI", "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertTrue(res.json()["detail"].startswith("Plant Health:"), res.json())
        res = self.post({"layer": "orthophoto", "format": "xyz", "dry_run": True})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_without_webodms_raster_export_a_painted_layer_says_so(self):
        import app.raster_utils
        with mock.patch.object(app.raster_utils, "export_raster", None):
            p, result = self.make({"layer": "dsm", "format": "png"})
        self.assertTrue(result["error"].startswith("WebODM's raster export isn't available"), result)
        self.assertFalse(os.path.exists(p["job"]["folder"]))

    def test_webodms_raster_export_on_this_webodm_takes_the_options_given(self):
        # The real one, called as make() calls it: a WebODM release that changes it fails here
        import inspect
        from app.raster_utils import export_raster
        self.assertEqual(list(inspect.signature(export_raster).parameters)[:3], ["input", "output", "progress_callback"])

    def test_a_cancel_while_painting_stops_the_job(self):
        import app.raster_utils
        cancelled = [False]

        def fake(input, output, progress_callback=None, **opts):
            cancelled[0] = True
            progress_callback("Processing", 10)
            raise AssertionError("not stopped")

        with mock.patch.object(app.raster_utils, "export_raster", fake):
            p, result = self.make({"layer": "dsm", "format": "png"}, should_cancel=lambda: cancelled[0])
        self.assertEqual(result, {"error": "Cancelled"})
        self.assertFalse(os.path.exists(p["job"]["folder"]))


    # The release review of 1.2.0

    def test_xyz_points_in_latitude_and_longitude_keep_their_decimals(self):
        _p, result = self.make({"layer": "dsm", "format": "xyz", "epsg": 4326, "scale": 4})
        self.assertNotIn("error", result)
        files = self.unzip(result)
        name = next(n for n in files if n.endswith(".xyz"))
        with open(files[name]) as f:
            x, y, z = f.readline().split()
        self.assertGreaterEqual(len(x.split(".")[1]), 8)
        self.assertGreaterEqual(len(y.split(".")[1]), 8)
        self.assertEqual(len(z.split(".")[1]), 3)


def gdal_open(path):
    from osgeo import gdal
    return gdal.Open(path)


class TestExportMessages(TweakUITestCase):
    """A GDAL or PROJ message shown to the user keeps only a path's file name"""

    def test_a_path_keeps_only_its_file_name_a_folder_with_spaces_too(self):
        self.assertEqual(export.without_paths(r"cannot open C:\Users\A Name\AppData\Local\proj\proj.db: no such file"),
                         "cannot open proj.db: no such file")
        self.assertEqual(export.without_paths("ERROR 4: /webodm/app/media/project/1/odm_orthophoto.tif: No such file"),
                         "ERROR 4: odm_orthophoto.tif: No such file")
        self.assertEqual(export.without_paths(r"Failed: C:\WebODM\tmp\x.tif and /webodm/a/b.tif both"), "Failed: x.tif and b.tif both")
        self.assertEqual(export.without_paths("a ratio of 1/2"), "a ratio of 1/2")
