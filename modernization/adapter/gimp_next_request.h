/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once
/* Private interface of the single-threaded native worker. */
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include <cairo.h>
#include <glib/gstdio.h>
#include <gexiv2/gexiv2.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <json-glib/json-glib.h>

#include "gimp_next_session.h"
#include "gimp_next_png8.h"
#include "gimp_next_json.h"

#include "libgimpbase/gimpbase.h"
#include "libgimpcolor/gimpcolor.h"
#include "libgimpmath/gimpmath.h"
#include "libgimpconfig/gimpconfig.h"
#include "config/gimpcoreconfig.h"
#include "gegl/gimp-babl.h"
#include "operations/operations-types.h"
#include "operations/gimpcurvesconfig.h"
#include "operations/gimplevelsconfig.h"
#include "operations/gimpcolorbalanceconfig.h"
#include "core/gimpcurve.h"
#include "core/gimp.h"
#include "core/gimp-utils.h"
#include "core/gimpboundary.h"
#include "core/gimpchannel.h"
#include "core/gimpchannel-select.h"
#include "core/gimpchannel-combine.h"
#include "core/gimpcontainer.h"
#include "core/gimpcontext.h"
#include "core/gimpdatafactory.h"
#include "core/gimpdrawable-bucket-fill.h"
#include "core/gimpdrawable-edit.h"
#include "core/gimpdrawable-filters.h"
#include "core/gimpdrawable-gradient.h"
#include "core/gimpdrawable-transform.h"
#include "core/gimpdrawablefilter.h"
#include "gegl/gimp-gegl-apply-operation.h"
#include "core/gimpfilter.h"
#include "core/gimpdrawable-stroke.h"
#include "core/gimpfilloptions.h"
#include "core/gimpgradient.h"
#include "core/gimpstrokeoptions.h"
#include "path/path-types.h"
#include "path/gimpanchor.h"
#include "core/gimpscanconvert.h"
#include "path/gimppath.h"
#include "path/gimpbezierstroke.h"
#include "core/gimpgrouplayer.h"
#include "core/gimpimage.h"
#include "core/gimpimage-quick-mask.h"
#include "core/gimpimage-color-profile.h"
#include "core/gimpimage-colormap.h"
#include "core/gimpimage-convert-data.h"
#include "core/gimpimage-convert-indexed.h"
#include "core/gimpimage-convert-precision.h"
#include "core/gimpimage-convert-type.h"
#include "core/gimpimage-crop.h"
#include "core/gimpimage-duplicate.h"
#include "core/gimpimage-flip.h"
#include "core/gimpimage-merge.h"
#include "core/gimpimage-metadata.h"
#include "core/gimpimage-private.h"
#include "core/gimpimage-resize.h"
#include "core/gimpimage-rotate.h"
#include "core/gimpimage-scale.h"
#include "core/gimpimage-undo.h"

/* Null-safe string equality helper (fixes D8 SIGSEGV when JSON passes wrong types). */
static inline gboolean
str_eq (const gchar *a,
        const gchar *b)
{
  return a != NULL && b != NULL && strcmp (a, b) == 0;
}
#include "core/gimpimage-undo-push.h"
#include "core/gimpitemstack.h"
#include "core/gimppalette.h"
#include "core/gimplayer.h"
#include "core/gimplayermask.h"
#include "core/gimplayer-floating-selection.h"
#include "core/gimplayer-new.h"
#include "core/gimplink.h"
#include "core/gimplinklayer.h"
#include "core/gimppickable.h"
#include "core/gimpprojectable.h"
#include "core/gimpprojection.h"
#include "core/gimprasterizable.h"
#include "core/gimpselection.h"
#include "core/gimpundostack.h"
#include "operations/layer-modes/gimp-layer-modes.h"
#include "text/gimpfont.h"
#include <pango/pango.h>
#include "text/gimptext.h"
#include "text/gimptextlayer.h"
#include "text/text-enums.h"

#ifdef G_OS_WIN32
#include <fcntl.h>
#include <io.h>
#else
#include <signal.h>
#include <unistd.h>
#endif

#define MAX_JSON    (4u * 1024 * 1024)
#define MAX_JSON_DEPTH 96u
#define MAX_BINARY (32u * 1024 * 1024)

typedef struct
{
  GimpNextSession *session;
  gchar           *session_id;
  GHashTable      *documents;
  GQueue           fit_tiles;
  guint64          next_document;
  guint64          next_interaction;
} Worker;

typedef struct
{
  GimpLayer *layer;
  gdouble    baseline;
} OpacityTarget;

typedef struct
{
  GimpImage          *image;
  gchar              *id;
  gchar              *name;
  gchar              *path;
  gboolean            imported;
  guint64             incarnation;
  guint64             revision;
  JsonArray          *open_warnings;
  JsonArray          *issues;
  JsonArray          *sel_contours;
  gboolean            sel_contours_valid;
  gboolean            sel_contours_truncated;
  gulong              mask_changed_handler;
  gboolean            protected_open;
  gboolean            faithful;
  gboolean            metadata_dirty;
  GimpChannel        *last_selection;  /* detached, session-only Reselect mask */
  GPtrArray          *history_sources;

  /* At most one transaction may be active in a document. */
  gchar              *interaction;
  GimpNextOpacity    *opacity;
  GimpLayer          *opacity_layer; /* borrowed from the gesture */
  gdouble             baseline;
  gboolean            opacity_updated;
  GArray             *opacity_targets; /* extra OpacityTarget entries for multi-select */
  GHashTable         *mode_preview_baselines; /* item id -> ModeBaseline */
  GimpNextPaint      *paint;
  GimpDrawable       *paint_drawable;
  GimpNextPaintTool   paint_tool;
  GimpNextPaintSource paint_source;
  gdouble             paint_size;
  gdouble             paint_hardness;
  gboolean            paint_pressure;
  gchar              *paint_color;
  GimpNextPaintExtra  paint_extra;
  GimpDrawableFilter *preview;
} Document;

typedef struct
{
  Worker      *worker;
  Document    *doc;
  gboolean     registered;
  const gchar *command;
  JsonObject  *args;
  JsonObject  *data;
  JsonObject  *error;
  guchar      *pixels;
  guint32      length;
} Request;

#define SHAPE_PARASITE_NAME "gimp-next-shape-v1"
#define ADJUSTMENT_PARASITE_NAME "aimp-adjustment-v1"
#include "gimp_next_cache.h"

void nc_text_install_hooks (void);
void nc_text_restore_hooks (void);
gboolean fail (Request *r, const gchar *code, const gchar *message, const gchar *target);
gboolean invalid (Request *r, const gchar *target);
gboolean native_error (Request *r, GError *error, const gchar *target);
gboolean valid_name (const gchar *name);
gboolean valid_hex (const gchar *color);
gboolean valid_fill (const gchar *fill);
gboolean enum_by_nick (GType type, const gchar *nick, gint *value);
gboolean optional_offset (JsonObject *args, const gchar *key, gint *value);
GimpLayer *lookup_layer (Request *r, const gchar *key);
GimpItem *component (Request *r, GimpLayer *layer);
JsonObject *snapshot_shape (GimpItem *item);
void flush_projection (GimpImage *image);
void cancel_interaction (Document *doc);
gboolean layer_destination (Request *r, GimpLayer *moving, GimpLayer **parent, gint *position);
gboolean replay_history_step (GimpImage *image, gboolean redo);
void start_interaction (Request *r, const gchar *key, const gchar *prefix);
gboolean check_interaction (Request *r, const gchar *key, gboolean active);
GimpLevelsConfig *new_levels (void);
void blur_plane_f32 (const gfloat *src, gfloat *dst, gint w, gint h, gint radius);
/* Text and link objects retain their native type after rasterization so
 * undo can restore their source. Only a live source restricts pixel edits. */
static inline gboolean
has_live_source (gpointer item)
{
  if (GIMP_IS_LINK_LAYER (item))
    return gimp_link_layer_is_monitored (GIMP_LINK_LAYER (item));

  return GIMP_IS_RASTERIZABLE (item) &&
         ! gimp_rasterizable_is_rasterized (GIMP_RASTERIZABLE (item));
}

/* An adjustment reads its backdrop on every render. Writing to its
 * cached layer buffer is invisible and loses the edit on the next render. */
static inline gboolean
is_live_adjustment (gpointer item)
{
  return GIMP_IS_LAYER (item) &&
         gimp_item_parasite_find (GIMP_ITEM (item), ADJUSTMENT_PARASITE_NAME);
}

static inline gboolean
requires_rasterization (gpointer item)
{
  return GIMP_IS_GROUP_LAYER (item) || has_live_source (item) || is_live_adjustment (item);
}

void rasterize_layer_content (GimpLayer *layer);
void parse_hex_rgb (const gchar *hex, gdouble *r, gdouble *g, gdouble *b);
gdouble smoothstep_d (gdouble edge0, gdouble edge1, gdouble x);
gboolean create_shape (Request *r);
gboolean update_shape (Request *r);
void read_source_placement (JsonObject *source, GimpMatrix3 *matrix, GimpInterpolationType *sampling);
void transform_source_placement (GimpItem *item, const GimpMatrix3 *change,
                                const GimpInterpolationType *resample);
gboolean paint_begin (Request *r, GimpLayer *layer);
gboolean paint_command (Request *r);
gboolean change_text (Request *r, GimpLayer *layer);
gboolean stage_text_change (Request *r, GimpLayer *layer, JsonObject *args, GimpText *draft);
gboolean text_draft_changed (GimpLayer *layer, GimpText *draft);
gboolean apply_text_draft (Request *r, GimpLayer *layer, GimpText *draft);
gboolean has_text_rotation (GimpText *text);
gboolean list_fonts (Request *r);
gboolean add_adjustment_cmd (Request *r);
gboolean frequency_separation_cmd (Request *r);
gboolean select_by_range_cmd (Request *r);
gboolean apply_lut_cmd (Request *r, GimpLayer *layer);

void snapshot_inline (JsonObject *result, const gchar *markup);
GimpChannel *find_alpha_channel (GimpImage *image, const gchar *value, gboolean allow_selection);
gboolean parse_paint_preset (Request *r, GimpNextPaintExtra *extra);

typedef struct {
  gint kind;
  gboolean relative;
  gdouble v[36];
} NcColorMix;

gboolean nc_read_mix (JsonObject *args, NcColorMix *mix);
