/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once
#include "gimp_next_session.h"
#include <json-glib/json-glib.h>

#define SMART_META "nc-embedded-meta-v1"
#define SMART_DATA "nc-embedded-source-v1"
#define SMART_XCF_LIMIT (128u * 1024 * 1024)

JsonObject *snapshot_parasite_json (GimpItem *item, const gchar *name);
void attach_parasite_json (GimpItem *item, const gchar *name, JsonObject *obj, gboolean undo);
const GimpParasite *nc_cache_find (GimpItem *item);
gchar *nc_cache_store (GimpImage *image, GBytes *bytes, gboolean undo);
void nc_cache_import_legacy (GimpImage *image);
void nc_cache_copy_referenced (GimpImage *from, GimpImage *to, gboolean undo);
void nc_cache_prune (GimpImage *image);
GPtrArray *nc_cache_watch_removals (GimpImage *image);
void nc_cache_unwatch (GimpImage *image, GPtrArray *watched);
