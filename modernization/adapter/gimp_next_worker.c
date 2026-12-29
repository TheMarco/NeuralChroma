/* SPDX-License-Identifier: GPL-3.0-or-later
 * GIMP-next protocol v1. All native objects live on the dispatch thread.
 */
#include "config.h"

#include "gimp_next_request.h"
#include "core/gimpimage-guides.h"
#include "path/gimpvectorlayer.h"
#include "core/gimpguide.h"
#include "core/gimpdrawablemodundo.h"
#include "gegl/gimp-gegl-loops.h"
#include "core/gimpimage-transform.h"
#include "core/gimp-transform-resize.h"
#include "core/gimppickable-contiguous-region.h"

static GimpLayer *
find_layer (GimpImage   *image,
            const gchar *value)
{
  gint      id = parse_id (value, "layer-");
  GimpItem *item = id ? gimp_item_get_by_id (image->gimp, id) : NULL;

  if (! GIMP_IS_LAYER (item) || gimp_item_get_image (item) != image ||
      ! gimp_item_is_attached (item))
    return NULL;
  return GIMP_LAYER (item);
}

GimpLayer *
lookup_layer (Request     *r,
              const gchar *key)
{
  GimpLayer *layer = find_layer (r->doc->image, get_string (r->args, key));

  if (! layer)
    fail (r, "INVALID_TARGET", "Layer not found in document", key);
  return layer;
}

static gboolean
layer_has_ancestor_in_array (GimpLayer *layer,
                             GPtrArray *array)
{
  GimpLayer *parent = gimp_layer_get_parent (layer);

  while (parent)
    {
      guint i;
      for (i = 0; i < array->len; i++)
        {
          if (g_ptr_array_index (array, i) == parent)
            return TRUE;
        }
      parent = gimp_layer_get_parent (parent);
    }
  return FALSE;
}

static GPtrArray *
resolve_target_layers (Request   *r,
                       GimpLayer *primary,
                       gboolean   prune_descendants)
{
  GPtrArray *targets = g_ptr_array_new ();

  if (json_object_has_member (r->args, "layerIds"))
    {
      JsonNode  *ids_node = json_object_get_member (r->args, "layerIds");
      JsonArray *arr;
      guint      len;
      guint      i;

      if (! ids_node || ! JSON_NODE_HOLDS_ARRAY (ids_node))
        {
          g_ptr_array_unref (targets);
          invalid (r, "layerIds");
          return NULL;
        }
      arr = json_node_get_array (ids_node);
      len = json_array_get_length (arr);
      if (len < 1 || len > 256)
        {
          g_ptr_array_unref (targets);
          invalid (r, "layerIds");
          return NULL;
        }
      for (i = 0; i < len; i++)
        {
          const gchar *lid = array_string (arr, i);
          GimpLayer   *found;
          guint        j;
          gboolean     dup = FALSE;

          if (! lid)
            {
              g_ptr_array_unref (targets);
              invalid (r, "layerIds");
              return NULL;
            }
          found = find_layer (r->doc->image, lid);
          if (! found)
            {
              g_ptr_array_unref (targets);
              fail (r, "INVALID_TARGET", "Layer not found in document", "layerIds");
              return NULL;
            }
          for (j = 0; j < targets->len; j++)
            {
              if (g_ptr_array_index (targets, j) == found)
                {
                  dup = TRUE;
                  break;
                }
            }
          if (! dup)
            g_ptr_array_add (targets, found);
        }
      if (prune_descendants && targets->len > 1)
        {
          GPtrArray *pruned = g_ptr_array_new ();
          for (i = 0; i < targets->len; i++)
            {
              GimpLayer *candidate = g_ptr_array_index (targets, i);
              if (! layer_has_ancestor_in_array (candidate, targets))
                g_ptr_array_add (pruned, candidate);
            }
          g_ptr_array_unref (targets);
          targets = pruned;
        }
      return targets;
    }

  if (! primary)
    {
      g_ptr_array_unref (targets);
      fail (r, "INVALID_TARGET", "Layer not found in document", "layerId");
      return NULL;
    }
  g_ptr_array_add (targets, primary);
  return targets;
}

static GimpDrawableFilter *
lookup_filter (Request      *r,
               GimpDrawable *drawable)
{
  gint                id = parse_id (get_string (r->args, "filterId"), "filter-");
  GimpDrawableFilter *filter;

  filter = id ? gimp_drawable_filter_get_by_id (r->doc->image->gimp, id) : NULL;
  if (! filter || gimp_drawable_filter_get_temporary (filter) ||
      gimp_drawable_filter_get_drawable (filter) != drawable ||
      ! gimp_drawable_has_filter (drawable, GIMP_FILTER (filter)))
    {
      fail (r, "INVALID_TARGET", "Filter not found on layer", "filterId");
      return NULL;
    }
  return filter;
}

GimpItem *
component (Request   *r,
           GimpLayer *layer)
{
  const gchar *name = get_string (r->args, "component");

  if (g_strcmp0 (name, "layer") == 0)
    return GIMP_ITEM (layer);
  if (g_strcmp0 (name, "mask") == 0 && gimp_layer_get_mask (layer))
    return GIMP_ITEM (gimp_layer_get_mask (layer));

  fail (r, "INVALID_TARGET", "No such layer component", "component");
  return NULL;
}

#define MAX_FILTER_PROPERTIES 6

typedef struct
{
  const gchar *key;
  const gchar *name;
  gdouble      minimum;
  gdouble      maximum;
  gdouble      initial;
} FilterProperty;

typedef struct
{
  const gchar   *operation;
  const gchar   *label;
  FilterProperty properties[MAX_FILTER_PROPERTIES];
} FilterSpec;

typedef struct
{
  const gchar *names[MAX_FILTER_PROPERTIES];
  gdouble      values[MAX_FILTER_PROPERTIES];
  guint        count;
} FilterValues;

/* One allowlist for protocol validation, defaults and live node snapshots.
 * The session also validates the installed GEGL property specs before writes.
 */
static const FilterSpec filter_specs[] =
{
  { "gegl:gaussian-blur", "Gaussian Blur", {
    { "stdDevX", "std-dev-x", 0, 250, 3 },
    { "stdDevY", "std-dev-y", 0, 250, 3 } } },
  { "gegl:exposure", "Exposure", {
    { "blackLevel", "black-level", -0.1, 0.1, 0 },
    { "exposure",   "exposure",    -4,   4,   0 } } },
  { "gegl:levels", "Levels", {
    { "inLow",   "in-low",   0, 1, 0 },
    { "inHigh",  "in-high",  0, 1, 1 },
    { "outLow",  "out-low",  0, 1, 0 },
    { "outHigh", "out-high", 0, 1, 1 } } },
  { "gegl:unsharp-mask", "Unsharp Mask", {
    { "stdDev",    "std-dev",   0.1, 100, 3 },
    { "scale",     "scale",     0,   10,  0.5 },
    { "threshold", "threshold", 0,   1,   0 } } },
  { "gegl:dropshadow", "Drop Shadow", {
    { "x",       "x",       -200, 200, 8 },
    { "y",       "y",       -200, 200, 10 },
    { "radius",  "radius",  0,    100, 16 },
    { "opacity", "opacity", 0,    2,   0.55 } } },
  { "gegl:hue-chroma", "Hue & Saturation", {
    { "hue",       "hue",       -180, 180, 0 },
    { "chroma",    "chroma",    -100, 100, 0 },
    { "lightness", "lightness", -100, 100, 0 } } },
  { "gegl:color-temperature", "White Balance", {
    { "originalTemperature", "original-temperature", 1000, 25000, 6500 },
    { "intendedTemperature", "intended-temperature", 1000, 25000, 6500 } } },
  { "gegl:shadows-highlights", "Shadows & Highlights", {
    { "shadows",    "shadows",    -100, 100, 0 },
    { "highlights", "highlights", -100, 100, 0 },
    { "whitepoint", "whitepoint", -10,  10,  0 },
    { "radius",     "radius",     0.5,  300, 100 } } },
  { "gegl:vignette", "Vignette", {
    { "radius",     "radius",     0.1, 3.0, 1.05 },
    { "softness",   "softness",   0.0, 1.0, 0.75 },
    { "gamma",      "gamma",      0.5, 5.0, 2.0 },
    { "proportion", "proportion", 0.0, 1.0, 1.0 } } },
  { "gegl:brightness-contrast", "Brightness & Contrast", {
    { "brightness", "brightness", -1.0, 1.0, 0.0 },
    { "contrast",   "contrast",    0.0, 2.0, 1.0 } } },
  { "gegl:invert-gamma", "Invert Colors", { { NULL } } },
  { "gegl:saturation", "Vibrance & Saturation", {
    { "scale", "scale", 0.0, 2.0, 1.0 } } },
  { "gegl:mono-mixer", "Black & White", {
    { "red",   "red",   -2.0, 2.0, 0.333 },
    { "green", "green", -2.0, 2.0, 0.334 },
    { "blue",  "blue",  -2.0, 2.0, 0.333 } } },
  { "gimp:posterize", "Posterize", {
    { "levels", "levels", 2.0, 64.0, 8.0 } } },
  { "gimp:threshold", "Threshold", {
    { "low",  "low",  0.0, 1.0, 0.5 },
    { "high", "high", 0.0, 1.0, 1.0 } } },
  { "gegl:motion-blur-linear", "Motion Blur", {
    { "length", "length",   0.0, 300.0, 14.0 },
    { "angle",  "angle", -180.0, 180.0,  0.0 } } },
  { "gegl:noise-rgb", "Film Grain / Noise", {
    { "red",   "red",   0.0, 1.0, 0.08 },
    { "green", "green", 0.0, 1.0, 0.08 },
    { "blue",  "blue",  0.0, 1.0, 0.08 },
    { "alpha", "alpha", 0.0, 1.0, 0.0 } } },
  { "gegl:median-blur", "Denoise / Median", {
    { "radius",     "radius",     0.0, 50.0,  3.0 },
    { "percentile", "percentile", 0.0, 100.0, 50.0 } } },
  { "gegl:high-pass", "High Pass", {
    { "stdDev",   "std-dev",  0.1, 100.0, 4.0 },
    { "contrast", "contrast", 0.0,   5.0, 1.0 } } },
  { "gegl:pixelize", "Pixelate / Mosaic", {
    { "sizeX", "size-x", 1.0, 256.0, 16.0 },
    { "sizeY", "size-y", 1.0, 256.0, 16.0 } } },
  { "gegl:lens-distortion", "Lens Distortion", {
    { "main",     "main",     -100.0, 100.0, 0.0 },
    { "edge",     "edge",     -100.0, 100.0, 0.0 },
    { "zoom",     "zoom",     -100.0, 100.0, 0.0 },
    { "brighten", "brighten", -100.0, 100.0, 0.0 } } },
  { "gegl:bloom", "Bloom / Soft Glow", {
    { "threshold", "threshold", 0.0, 100.0, 50.0 },
    { "softness",  "softness",  0.0, 100.0, 25.0 },
    { "radius",    "radius",    0.0, 100.0, 18.0 },
    { "strength",  "strength",  0.0, 100.0, 45.0 } } },
  { "gegl:noise-reduction", "Smart Denoise", {
    { "iterations", "iterations", 0.0, 32.0, 4.0 } } },
  { "gegl:focus-blur", "Optical Focus Blur", {
    { "blurRadius", "blur-radius", 0.0, 100.0, 12.0 },
    { "radius",     "radius",      0.0,   2.0, 0.45 },
    { "focus",      "focus",       0.0,   1.0, 0.30 },
    { "x",          "x",           0.0,   1.0, 0.50 },
    { "y",          "y",           0.0,   1.0, 0.50 } } },
  { "gimp:levels", "Levels", { { NULL } } },
  { "gimp:curves", "Curves", { { NULL } } },
  { "gimp:color-balance", "Color Balance", { { NULL } } }
};

static const FilterSpec *
filter_spec (const gchar *operation)
{
  guint i;

  for (i = 0; i < G_N_ELEMENTS (filter_specs); i++)
    if (g_strcmp0 (operation, filter_specs[i].operation) == 0)
      return &filter_specs[i];
  return NULL;
}

static gboolean
session_inventory (Request *r)
{
  static const struct
  {
    const gchar *format, *loader, *saver;
    gboolean     required;
  } codecs[] =
  {
    { "xcf",  "gimp:xcf-load",  "gimp:xcf-save",  TRUE  },
    { "png",  "gegl:png-load",  "gegl:png-save",  TRUE  },
    { "jpeg", "gegl:jpg-load",  "libjpeg",        TRUE  },
    { "webp", "gegl:webp-load", "gegl:webp-save", FALSE },
    { "tiff", "gegl:tiff-load", "gegl:tiff-save", FALSE },
    { "hdr",  "gegl:rgbe-load", "rgbe",           FALSE }
  };
  JsonArray *formats = json_array_new ();
  JsonArray *filters = json_array_new ();
  gint       major, minor, micro;
  gchar      version[40];
  guint      i, n_ops;
  gchar    **ops = gegl_list_operations (&n_ops);

  g_free (ops);
  json_object_set_string_member (r->data, "gimpVersion", GIMP_VERSION);
  gegl_get_version (&major, &minor, &micro);
  g_snprintf (version, sizeof (version), "%d.%d.%d", major, minor, micro);
  json_object_set_string_member (r->data, "geglVersion", version);
  babl_get_version (&major, &minor, &micro);
  g_snprintf (version, sizeof (version), "%d.%d.%d", major, minor, micro);
  json_object_set_string_member (r->data, "bablVersion", version);
  json_object_set_boolean_member (r->data, "gtkLinked", FALSE);
  json_object_set_int_member (r->data, "totalGeglOperations", n_ops);

  for (i = 0; i < G_N_ELEMENTS (codecs); i++)
    {
      JsonObject *entry = json_object_new ();
      gboolean    native = str_eq (codecs[i].format, "xcf");

      json_object_set_string_member (entry, "format", codecs[i].format);
      json_object_set_string_member (entry, "loaderOp", codecs[i].loader);
      json_object_set_string_member (entry, "saverOp", codecs[i].saver);
      json_object_set_boolean_member (entry, "required", codecs[i].required);
      json_object_set_boolean_member (entry, "canImport", native || gegl_has_operation (codecs[i].loader));
      json_object_set_boolean_member (entry, "canExport",
                                      native || str_eq (codecs[i].format, "jpeg") || str_eq (codecs[i].format, "hdr") ||
                                      gegl_has_operation (codecs[i].saver));
      json_array_add_object_element (formats, entry);
    }
  for (i = 0; i < G_N_ELEMENTS (filter_specs); i++)
    {
      JsonObject       *entry = json_object_new ();
      const FilterSpec *spec = &filter_specs[i];

      json_object_set_string_member (entry, "operation", spec->operation);
      json_object_set_string_member (entry, "label", spec->label);
      json_object_set_boolean_member (entry, "available", gegl_has_operation (spec->operation));
      json_array_add_object_element (filters, entry);
    }
  json_object_set_array_member (r->data, "codecs", formats);
  json_object_set_array_member (r->data, "liveFilters", filters);
  return TRUE;
}

static const gchar * const curve_channels[] = { "value", "red", "green", "blue", "alpha", NULL };
static const gchar * const color_balance_ranges[] = { "shadows", "midtones", "highlights", NULL };

static void
snapshot_color_balance (GeglNode   *node,
                        JsonObject *props)
{
  GimpColorBalanceConfig *config = NULL;
  JsonObject             *ranges;
  gint                    active;
  gint                    i;

  gegl_node_get (node, "config", &config, NULL);
  if (! config)
    return;

  active = (gint) config->range;
  if (active < 0 || active > 2)
    active = GIMP_TRANSFER_MIDTONES;

  ranges = json_object_new ();
  for (i = 0; i < 3; i++)
    {
      JsonObject *entry = json_object_new ();
      json_object_set_double_member (entry, "cyanRed", config->cyan_red[i]);
      json_object_set_double_member (entry, "magentaGreen", config->magenta_green[i]);
      json_object_set_double_member (entry, "yellowBlue", config->yellow_blue[i]);
      json_object_set_object_member (ranges, color_balance_ranges[i], entry);
    }

  json_object_set_string_member (props, "range", color_balance_ranges[active]);
  json_object_set_double_member (props, "cyanRed", config->cyan_red[active]);
  json_object_set_double_member (props, "magentaGreen", config->magenta_green[active]);
  json_object_set_double_member (props, "yellowBlue", config->yellow_blue[active]);
  json_object_set_boolean_member (props, "preserveLuminosity", config->preserve_luminosity);
  json_object_set_object_member (props, "ranges", ranges);
  g_object_unref (config);
}

static JsonArray *
curve_points (GimpCurve *curve)
{
  JsonArray *points = json_array_new ();
  gint       i;

  for (i = 0; i < gimp_curve_get_n_points (curve); i++)
    {
      JsonArray *pair = json_array_new ();
      gdouble    x, y;

      gimp_curve_get_point (curve, i, &x, &y);
      json_array_add_double_element (pair, x);
      json_array_add_double_element (pair, y);
      json_array_add_array_element (points, pair);
    }
  return points;
}

static void
snapshot_curves (GeglNode   *node,
                 JsonObject *props)
{
  GimpCurvesConfig *config = NULL;
  JsonObject       *channels = json_object_new ();
  gint              active, i;

  gegl_node_get (node, "config", &config, NULL);
  if (! config)
    {
      json_object_unref (channels);
      return;
    }

  /* XCF serializes all five splines, but restores the UI channel to
   * Value. Look at the points, since deserialized curves lose the
   * identity fast-path flag even on untouched channels.
   */
  active = config->channel;
  for (i = 0; curve_channels[i]; i++)
    {
      GimpCurve *curve = config->curve[i];

      if (curve->n_points == 2 &&
          curve->points[0].x == 0 && curve->points[0].y == 0 &&
          curve->points[1].x == 1 && curve->points[1].y == 1)
        continue;
      if (! json_object_get_size (channels))
        active = i;
      json_object_set_array_member (channels, curve_channels[i], curve_points (curve));
    }
  if (json_object_has_member (channels, curve_channels[config->channel]))
    active = config->channel;
  json_object_set_string_member (props, "channel", curve_channels[active]);
  json_object_set_array_member (props, "points", curve_points (config->curve[active]));
  if (json_object_get_size (channels) > 1)
    json_object_set_object_member (props, "channels", channels);
  else
    json_object_unref (channels);
  g_object_unref (config);
}

static void
snapshot_levels (GeglNode   *node,
                 JsonObject *props)
{
  GimpLevelsConfig *config = NULL;
  JsonObject       *channels;

  gegl_node_get (node, "config", &config, NULL);
  if (! config) return;
  channels = json_object_new ();
  for (guint i = 0; i <= 3; i++)
    {
      JsonObject *row = i == 0 ? props : json_object_new ();

      json_object_set_double_member (row, "inLow",   config->low_input[i]);
      json_object_set_double_member (row, "inHigh",  config->high_input[i]);
      json_object_set_double_member (row, "gamma",   config->gamma[i]);
      json_object_set_double_member (row, "outLow",  config->low_output[i]);
      json_object_set_double_member (row, "outHigh", config->high_output[i]);
      if (i) json_object_set_object_member (channels, curve_channels[i], row);
    }
  json_object_set_object_member (props, "levelChannels", channels);
  g_object_unref (config);
}

static JsonArray *
snapshot_filters (GimpDrawable *drawable)
{
  GimpContainer *filters = gimp_drawable_get_filters (drawable);
  JsonArray     *result = json_array_new ();
  gint           i;

  for (i = 0; i < gimp_container_get_n_children (filters); i++)
    {
      GimpObject         *item = gimp_container_get_child_by_index (filters, i);
      GimpDrawableFilter *filter;
      GeglNode           *node;
      const gchar        *operation;
      JsonObject         *entry;
      JsonObject         *props;
      const FilterSpec   *spec;
      guint               j;

      if (! GIMP_IS_DRAWABLE_FILTER (item))
        continue;
      filter = GIMP_DRAWABLE_FILTER (item);
      if (gimp_drawable_filter_get_temporary (filter))
        continue;

      node = gimp_drawable_filter_get_operation (filter);
      operation = gegl_node_get_operation (node);
      entry = json_object_new ();
      props = json_object_new ();
      set_id (entry, "id", "filter", gimp_drawable_filter_get_id (filter));
      json_object_set_string_member (entry, "name", gimp_object_get_name (item));
      json_object_set_string_member (entry, "operation", operation);
      json_object_set_boolean_member (entry, "visible", gimp_filter_get_active (GIMP_FILTER (filter)));
      {
        const gchar *nick = NULL;
        gimp_enum_get_value (GIMP_TYPE_LAYER_MODE, gimp_drawable_filter_get_paint_mode (filter),
                             NULL, &nick, NULL, NULL);
        json_object_set_string_member (entry, "blendMode", nick ? nick : "replace");
        json_object_set_double_member (entry, "opacity", gimp_drawable_filter_get_opacity (filter));
      }
      spec = filter_spec (operation);
      if (str_eq (operation, "gimp:levels"))
        snapshot_levels (node, props);
      else if (str_eq (operation, "gimp:curves"))
        snapshot_curves (node, props);
      else if (str_eq (operation, "gimp:color-balance"))
        snapshot_color_balance (node, props);
      for (j = 0; spec && j < MAX_FILTER_PROPERTIES && spec->properties[j].key; j++)
        {
          const FilterProperty *prop = &spec->properties[j];
          GParamSpec           *pspec = gegl_node_find_property (node, prop->name);
          gdouble               value = 0.0;

          if (pspec && G_IS_PARAM_SPEC_INT (pspec))
            {
              gint iv = 0;
              gegl_node_get (node, prop->name, &iv, NULL);
              value = (gdouble) iv;
            }
          else if (pspec && G_IS_PARAM_SPEC_UINT (pspec))
            {
              guint uv = 0;
              gegl_node_get (node, prop->name, &uv, NULL);
              value = (gdouble) uv;
            }
          else
            gegl_node_get (node, prop->name, &value, NULL);
          json_object_set_double_member (props, prop->key, value);
        }
      json_object_set_object_member (entry, "properties", props);
      json_array_add_object_element (result, entry);
    }
  return result;
}





static JsonObject *
snapshot_text (GimpTextLayer *layer)
{
  GimpText         *text = gimp_text_layer_get_text (layer);
  JsonObject       *result = json_object_new ();
  g_autofree gchar *plain = NULL;
  guchar            rgba[4] = { 0 };
  gchar             hex[8];

  if (text && ! text->text && text->markup)
    plain = gimp_markup_extract_text (text->markup);
  if (text && text->color)
    gegl_color_get_pixel (text->color, babl_format ("R'G'B'A u8"), rgba);
  g_snprintf (hex, sizeof (hex), "#%02x%02x%02x", rgba[0], rgba[1], rgba[2]);
  json_object_set_string_member (result, "content", text && text->text ? text->text :
                                  (plain ? plain : ""));
  json_object_set_string_member (result, "font", text && text->font ?
                                  gimp_object_get_name (text->font) : "");
  json_object_set_double_member (result, "fontSize", text ? text->font_size : 0.0);
  json_object_set_string_member (result, "colorHex", hex);
  json_object_set_double_member (result, "lineSpacing", text ? text->line_spacing : 0.0);
  json_object_set_double_member (result, "letterSpacing", text ? text->letter_spacing : 0.0);
  if (text && has_text_rotation (text))
    json_object_set_double_member (result, "rotation",
                                   atan2 (text->transformation.coeff[1][0],
                                          text->transformation.coeff[0][0]) * 180.0 / G_PI);
  {
    const gchar *justify = "left";
    const gchar *box_mode = "dynamic";

    if (text)
      {
        gimp_enum_get_value (GIMP_TYPE_TEXT_JUSTIFICATION, text->justify,
                             NULL, &justify, NULL, NULL);
        gimp_enum_get_value (GIMP_TYPE_TEXT_BOX_MODE, text->box_mode,
                             NULL, &box_mode, NULL, NULL);
      }
    json_object_set_string_member (result, "justify", justify ? justify : "left");
    json_object_set_string_member (result, "boxMode", box_mode ? box_mode : "dynamic");
    json_object_set_double_member (result, "boxWidth", text ? text->box_width : 0.0);
    json_object_set_double_member (result, "boxHeight", text ? text->box_height : 0.0);
    json_object_set_boolean_member (result, "hasMarkup", text && text->markup != NULL);
    if (text && text->markup) snapshot_inline (result,text->markup);
  }
  return result;
}

static JsonObject *
snapshot_link (GimpLinkLayer *layer)
{
  GimpLink    *link = gimp_link_layer_get_link (layer);
  GFile       *file = gimp_link_get_file (link, NULL, NULL);
  JsonObject  *result = json_object_new ();
  GimpMatrix3  matrix;
  gint         width, height;

  gimp_link_get_size (link, &width, &height);
  gimp_link_layer_get_transform (layer, &matrix, NULL, NULL, NULL);
  json_object_set_string_member (result, "path", g_file_peek_path (file));
  json_object_set_boolean_member (result, "broken", gimp_link_is_broken (link));
  json_object_set_double_member (result, "scaleX", hypot (matrix.coeff[0][0], matrix.coeff[1][0]));
  json_object_set_double_member (result, "scaleY", hypot (matrix.coeff[0][1], matrix.coeff[1][1]));
  json_object_set_int_member (result, "originalWidth", width);
  json_object_set_int_member (result, "originalHeight", height);
  return result;
}

#define NC_BOARD "nc-artboard-v1"
static gboolean board_bounds (GimpLayer *layer, GeglRectangle *bounds);
static void scale_with_boards (GimpImage *image, gint w, gint h, GimpInterpolationType interp);
#define NC_PATH_TYPE "nc-path-type-v1"
#define NC_VECTOR "nc-vector-path-v1"
#define NC_PARTS "nc-vector-parts-v1"
static JsonArray *vector_parts (GimpItem *mask);
#define NC_TYPE "nc-type-style-v1"
static JsonArray *snapshot_styles (GimpImage *image);
static GimpItem *linked_path (GimpItem *item);
static gboolean path_in_use (GimpImage *image, GimpItem *path);
#define NC_FILTER_MASK "nc-filter-mask-v1"
#define NC_FILTER_MASK_VERSION "nc-filter-mask-version"
static const gchar *parasite_string (GimpItem *item, const gchar *name);
static void attach_uid (GimpItem *item, const gchar *name, const gchar *uid, gboolean undo);
static const guint8 *nc_filter_mask (GimpItem *item, guint *width, guint *height);
#define STYLES_PARASITE_NAME "aimp-layer-styles-v1"
#define LAYER_UID_PARASITE_NAME "nc-layer-uid"
#define FX_OWNER_PARASITE_NAME "nc-fx-owner-uid"
#define FX_HOST_PARASITE_NAME "aimp-fx-host-id"
#define AI_RECIPE_PARASITE_NAME "neuralchroma-ai-recipe-v1"

JsonObject *
snapshot_shape (GimpItem *item)
{
  return snapshot_parasite_json (item, SHAPE_PARASITE_NAME);
}

static JsonObject *current_mask_settings (GimpLayerMask *mask);
static JsonObject *snapshot_fill_source (GimpItem *item);

static JsonArray *
snapshot_layers (GimpContainer *layers)
{
  JsonArray *result = json_array_new ();
  gint       i;

  for (i = 0; layers && i < gimp_container_get_n_children (layers); i++)
    {
      GimpLayer     *layer = GIMP_LAYER (gimp_container_get_child_by_index (layers, i));
      GimpItem      *item = GIMP_ITEM (layer);
      GimpLayerMask *mask = gimp_layer_get_mask (layer);
      GimpContainer *children = gimp_viewable_get_children (GIMP_VIEWABLE (layer));
      const gchar   *kind = children ? "group" : gimp_item_is_text_layer (item) ? "text" : "layer";
      const gchar   *mode = NULL;
      JsonObject    *entry = json_object_new ();
      gint           x, y;

      gimp_item_get_offset (item, &x, &y);
      gimp_enum_get_value (GIMP_TYPE_LAYER_MODE, gimp_layer_get_mode (layer),
                           NULL, &mode, NULL, NULL);
      set_id (entry, "id", "layer", gimp_item_get_id (item));
      json_object_set_string_member (entry, "name", gimp_object_get_name (layer));
      if (gimp_item_is_link_layer (item))
        {
          kind = "link";
          json_object_set_object_member (entry, "link", snapshot_link (GIMP_LINK_LAYER (layer)));
        }
      json_object_set_string_member (entry, "kind", kind);
      if (gimp_item_is_text_layer (item))
        json_object_set_object_member (entry, "text", snapshot_text (GIMP_TEXT_LAYER (layer)));
      else
        {
          JsonObject *shape = snapshot_shape (item);

          if (shape)
            json_object_set_object_member (entry, "shape", shape);
        }
      json_object_set_string_member (entry, "mode", mode);
      json_object_set_int_member (entry, "offsetX", x);
      json_object_set_int_member (entry, "offsetY", y);
      json_object_set_int_member (entry, "width", gimp_item_get_width (item));
      json_object_set_int_member (entry, "height", gimp_item_get_height (item));
      json_object_set_double_member (entry, "opacity", gimp_layer_get_opacity (layer));
      json_object_set_boolean_member (entry, "visible", gimp_item_get_visible (item));
      if (mask)
        {
          JsonObject *settings = current_mask_settings (mask);
          if (settings) json_object_set_object_member (entry, "maskSettings", settings);
        }
      json_object_set_boolean_member (entry, "lockAlpha", gimp_layer_get_lock_alpha (layer));
      json_object_set_boolean_member (entry, "lockPosition", gimp_item_get_lock_position (item));
      json_object_set_int_member (entry, "colorTag", gimp_item_get_color_tag (item));
      json_object_set_boolean_member (entry, "lockContent", gimp_item_get_lock_content (item));
      json_object_set_boolean_member (entry, "clipped",
                                      gimp_layer_get_composite_mode (layer) == GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP);
      {
        JsonObject *adj = snapshot_parasite_json (item, ADJUSTMENT_PARASITE_NAME);
        JsonObject *styles = snapshot_parasite_json (item, STYLES_PARASITE_NAME);
        JsonObject *ai_recipe = snapshot_parasite_json (item, AI_RECIPE_PARASITE_NAME);

        JsonObject *smart = snapshot_parasite_json (item, SMART_META);
        JsonObject *type = snapshot_parasite_json (item, NC_PATH_TYPE);
        JsonObject *fill = snapshot_fill_source (item);
        JsonObject *board = snapshot_parasite_json (item, NC_BOARD);
        GeglRectangle frame;
        if (board && board_bounds (layer, &frame))
          {
            json_object_set_int_member (board, "x", frame.x);
            json_object_set_int_member (board, "y", frame.y);
            json_object_set_int_member (board, "width", frame.width);
            json_object_set_int_member (board, "height", frame.height);
            json_object_set_object_member (entry,"artboard",board);
          }
        else if (board) json_object_unref (board);
        if (type)
          {
            GimpItem *path=linked_path (item);
            if (path) set_id (entry,"typePathId","path",gimp_item_get_id (path));
            json_object_set_object_member (entry,"pathType",type);
          }
        if (fill) json_object_set_object_member (entry, "fillSource", fill);
        {
          JsonObject *rig = snapshot_parasite_json (item,"nc-warp-rig-v1");
          gint64 tattoo;
          GimpLayer *source;
          if (rig && get_int (rig,"tattoo",&tattoo) && tattoo > 0 && tattoo <= G_MAXUINT32 &&
              (source = gimp_image_get_layer_by_tattoo (gimp_item_get_image (item),tattoo)) && GIMP_ITEM (source) != item &&
              gimp_item_get_width (GIMP_ITEM (source)) == gimp_item_get_width (item) &&
              gimp_item_get_height (GIMP_ITEM (source)) == gimp_item_get_height (item))
            {
              set_id (rig,"sourceId","layer",gimp_item_get_id (GIMP_ITEM (source)));
              json_object_set_object_member (entry,"warpRig",rig);
            }
          else if (rig) json_object_unref (rig);
        }
        if (gimp_item_parasite_find (item, FX_OWNER_PARASITE_NAME))
          json_object_set_boolean_member (entry, "styleCompanion", TRUE);
        if (gimp_item_parasite_find (item, NC_FILTER_MASK))
          json_object_set_boolean_member (entry, "hasFilterMask", TRUE);
        if (parasite_string (item, NC_FILTER_MASK_VERSION))
          json_object_set_string_member (entry, "filterMaskVersion", parasite_string (item, NC_FILTER_MASK_VERSION));
        if (smart)
          json_object_set_object_member (entry, "smartObject", smart);
        if (adj)
          json_object_set_object_member (entry, "adjustment", adj);
        if (styles)
          json_object_set_object_member (entry, "styles", styles);
        if (ai_recipe)
          json_object_set_object_member (entry, "aiRecipe", ai_recipe);
      }
      json_object_set_boolean_member (entry, "hasAlpha", gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)));
      if (mask && parasite_string (GIMP_ITEM (mask), NC_VECTOR))
        {
          GimpItem *path = linked_path (GIMP_ITEM (mask));
          json_object_set_boolean_member (entry,"vectorMask",TRUE);
          if (path) set_id (entry,"vectorPathId","path",gimp_item_get_id (path));
          if (gimp_item_parasite_find (GIMP_ITEM (mask),NC_PARTS))
            json_object_set_array_member (entry,"vectorParts",vector_parts (GIMP_ITEM (mask)));
        }
      if (parasite_string (item, NC_TYPE))
        json_object_set_string_member (entry,"typeStyleId",parasite_string (item, NC_TYPE));
      json_object_set_boolean_member (entry, "hasMask", mask != NULL);
      json_object_set_boolean_member (entry, "maskApplied", mask && gimp_layer_get_apply_mask (layer));
      json_object_set_boolean_member (entry, "showMask", mask && gimp_layer_get_show_mask (layer));
      if (mask)
        set_id (entry, "maskId", "mask", gimp_item_get_id (GIMP_ITEM (mask)));
      else
        json_object_set_null_member (entry, "maskId");
      json_object_set_boolean_member (entry, "maskLockContent",
                                      mask && gimp_item_get_lock_content (GIMP_ITEM (mask)));
      json_object_set_array_member (entry, "filters", snapshot_filters (GIMP_DRAWABLE (layer)));
      json_object_set_array_member (entry, "children", snapshot_layers (children));
      json_array_add_object_element (result, entry);
    }
  return result;
}

/* The dispatch thread owns all undo objects. Keep the identity on the
 * object across undo/redo, independent of depth and allocator reuse.
 */
static guint64
undo_entry_id (GimpUndo *undo)
{
  static guint64 next_id = 1;
  guint64       *id;

  if (! undo)
    return 0;

  id = g_object_get_data (G_OBJECT (undo), "nc-undo-id");
  if (! id)
    {
      id = g_new (guint64, 1);
      *id = next_id++;
      g_object_set_data_full (G_OBJECT (undo), "nc-undo-id", id, g_free);
    }

  return *id;
}

static void
snapshot_stack (JsonObject    *history,
                GimpUndoStack *stack,
                gboolean       redo)
{
  GimpUndo    *top = gimp_undo_stack_peek (stack);
  const gchar *label = redo ? "redoLabel" : "undoLabel";

  json_object_set_boolean_member (history, redo ? "canRedo" : "canUndo", top != NULL);
  json_object_set_int_member (history, redo ? "redoDepth" : "undoDepth",
                              gimp_undo_stack_get_depth (stack));
  if (! redo)
    {
      json_object_set_int_member (history, "undoCount", gimp_undo_stack_get_depth (stack));
      json_object_set_int_member (history, "undoTopId", undo_entry_id (top));
    }
  if (top && gimp_object_get_name (top))
    json_object_set_string_member (history, label, gimp_object_get_name (top));
  else
    json_object_set_null_member (history, label);
}

static JsonArray *
indexed_colors (GimpImage *image)
{
  JsonArray *colors = json_array_new ();
  gint       count = 0;
  g_autofree guchar *rgb = gimp_palette_get_colormap (gimp_image_get_colormap_palette (image),
                                                       babl_format ("R'G'B' u8"), &count);

  for (gint i = 0; i < count; i++)
    {
      gchar hex[8];
      g_snprintf (hex, sizeof (hex), "#%02x%02x%02x", rgb[3*i], rgb[3*i+1], rgb[3*i+2]);
      json_array_add_string_element (colors, hex);
    }
  return colors;
}

static JsonObject *
snapshot_color_profile (GimpImage *image)
{
  GimpColorProfile  *profile = gimp_image_get_color_profile (image);
  GimpColorProfile  *builtin = gimp_image_get_builtin_color_profile (image);
  GimpColorProfile  *sim = gimp_image_get_simulation_profile (image);
  GimpImageBaseType  bt = gimp_image_get_base_type (image);
  const gchar       *base_s = bt == GIMP_GRAY ? "grayscale" :
                              bt == GIMP_INDEXED ? "indexed" : "rgb";
  JsonObject        *result = json_object_new ();

  /* Both profiles are borrowed. An untagged image uses its format's profile. */
  if (! profile)
    profile = builtin;

  json_object_set_string_member (result, "name", gimp_color_profile_get_label (profile));
  json_object_set_string_member (result, "baseType", base_s);
  if (bt == GIMP_INDEXED)
    json_object_set_array_member (result, "indexedColors", indexed_colors (image));
  json_object_set_boolean_member (result, "isRgb", bt == GIMP_RGB);
  json_object_set_boolean_member (result, "isLinear", gimp_color_profile_is_linear (profile));
  json_object_set_boolean_member (result, "isBuiltin", gimp_color_profile_is_equal (profile, builtin));
  json_object_set_string_member (result, "simulationName",
                                 sim && gimp_color_profile_get_label (sim)
                                   ? gimp_color_profile_get_label (sim)
                                   : "");
  json_object_set_boolean_member (result, "isCmykProof",
                                  sim != NULL && gimp_color_profile_is_cmyk (sim));
  return result;
}

static void
set_rect (JsonObject *object,
          gint        x,
          gint        y,
          gint        width,
          gint        height)
{
  json_object_set_int_member (object, "x", x);
  json_object_set_int_member (object, "y", y);
  json_object_set_int_member (object, "width", width);
  json_object_set_int_member (object, "height", height);
}

static void
record_open_warning (Document    *doc,
                     const gchar *message)
{
  JsonObject       *issue = json_object_new ();
  const gchar      *classification = "approximate";
  const gchar      *summary = "Some project data could not be restored";
  const gchar      *discard = strstr (message, ") was discarded.");
  const gchar      *link = strstr (message, "link layer \"");
  g_autofree gchar *resource = NULL;
  g_autofree gchar *label = NULL;
  GimpLayer        *layer = NULL;
  gboolean          faithful = FALSE;

  /* xcf_load_effect reports the filter's display name and operation,
   * but drops the node before the adapter can inspect its owner.
   */
  if (strstr (message, "embedded ICC profile"))
    summary = "The embedded ICC profile could not be applied";
  else if (discard)
    {
      const gchar *op = g_strrstr_len (message, discard - message, " (");
      const gchar *quote = strchr (message, '"');

      if (op)
        {
          resource = g_strndup (op + 2, discard - op - 2);
          if (quote && quote + 1 < op && op[-1] == '"')
            label = g_strndup (quote + 1, op - quote - 2);
        }
      classification = "needs-resource";
      summary = "An unavailable filter was discarded";
    }
  else if (link && strstr (link, "downgraded to a raster layer"))
    {
      const gchar *start = strchr (link, '"') + 1;
      const gchar *end = strchr (start, '"');

      if (end)
        label = g_strndup (start, end - start);
      classification = "appearance-only";
      summary = "A linked layer was opened as raster pixels";
      faithful = TRUE;
    }
  else if (strstr (message, "was discarded") || strstr (message, "not installed"))
    {
      const gchar *start = strstr (message, "gegl:");

      if (start)
        resource = g_strndup (start, strcspn (start, "'\" )\n"));
      classification = "needs-resource";
      summary = "A project resource was unavailable";
    }
  else if (strstr (message, "metadata") || strstr (message, "exif-data") ||
           g_str_has_prefix (message, "Ignoring off-canvas"))
    faithful = TRUE;

  if (label)
    {
      GList *layers = gimp_image_get_layer_list (doc->image);
      GList *iter;

      /* A filter name can include its layer name. Require a unique
       * whole-name match, leaving ambiguous owners unassigned.
       */
      for (iter = layers; iter; iter = iter->next)
        {
          const gchar *name = gimp_object_get_name (iter->data);
          const gchar *match = name && *name ? strstr (label, name) : NULL;

          if (match && (match == label || match[-1] == ' ') &&
              (! match[strlen (name)] || match[strlen (name)] == ' '))
            {
              if (layer)
                {
                  layer = NULL;
                  break;
                }
              layer = iter->data;
            }
        }
      g_list_free (layers);
    }
  if (layer)
    set_id (issue, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  else
    json_object_set_null_member (issue, "layerId");
  json_object_set_string_member (issue, "layerName", layer ? gimp_object_get_name (layer) : NULL);
  json_object_set_string_member (issue, "resource", resource);
  json_object_set_string_member (issue, "classification", classification);
  json_object_set_string_member (issue, "summary", summary);
  json_object_set_string_member (issue, "detail", message);
  json_object_set_boolean_member (issue, "canDisplayFaithfully", faithful);
  json_array_add_object_element (doc->issues, issue);
  json_array_add_string_element (doc->open_warnings, message);
  doc->faithful = doc->faithful && faithful;
  doc->protected_open = TRUE;
}

static JsonArray *
snapshot_paths (GimpImage *image)
{
  JsonArray *result = json_array_new ();
  GList     *paths = gimp_image_get_path_list (image);
  GList     *iter;

  for (iter = paths; iter; iter = iter->next)
    {
      GimpPath   *path = iter->data;
      GimpStroke *stroke = NULL;
      JsonObject *entry = json_object_new ();
      gint        anchors = 0;

      while ((stroke = gimp_path_stroke_get_next (path, stroke)))
        {
          GList *points = gimp_stroke_get_draw_anchors (stroke);

          anchors += g_list_length (points);
          g_list_free (points);
        }
      set_id (entry, "id", "path", gimp_item_get_id (GIMP_ITEM (path)));
      json_object_set_string_member (entry, "name", gimp_object_get_name (path));
      json_object_set_boolean_member (entry, "visible", gimp_item_get_visible (GIMP_ITEM (path)));
      json_object_set_int_member (entry, "strokeCount", gimp_path_get_n_strokes (path));
      json_object_set_int_member (entry, "anchorCount", anchors);
      json_array_add_object_element (result, entry);
    }
  g_list_free (paths);
  return result;
}

/* Extract pixel-accurate closed polygon contours of the selection mask using
 * GIMP's native boundary tracer so compound selections (Shift-Add L-shapes,
 * disconnected islands, Option-Subtract holes, Lasso, Magic Wand, Invert)
 * render authentic multi-loop marching ants instead of a single bounding box.
 */
static JsonArray *
snapshot_selection_contours (Document    *doc,
                             GimpChannel *mask,
                             gint         x,
                             gint         y,
                             gint         w,
                             gint         h)
{
  JsonArray    *contours = json_array_new ();
  GeglBuffer   *buffer;
  GeglRectangle rect;
  GimpBoundSeg *raw_segs = NULL;
  GimpBoundSeg *use_segs = NULL;
  gint          num_raw = 0;
  gint          num_groups = 0;
  gint          num_use = 0;
  gint          idx = 0;
  gint          total_pts = 0;
  const gint    MAX_TOTAL_PTS = 32000;

  doc->sel_contours_truncated = FALSE;

  if (! mask || w <= 0 || h <= 0)
    return contours;

  buffer = gimp_drawable_get_buffer (GIMP_DRAWABLE (mask));
  if (! buffer)
    return contours;

  rect.x = x;
  rect.y = y;
  rect.width = w;
  rect.height = h;

  raw_segs = gimp_boundary_find (buffer, &rect,
                                 babl_format ("Y float"),
                                 GIMP_BOUNDARY_IGNORE_BOUNDS,
                                 0, 0, 0, 0,
                                 GIMP_BOUNDARY_HALF_WAY,
                                 &num_raw);
  if (! raw_segs || num_raw <= 0)
    {
      g_free (raw_segs);
      return contours;
    }

  use_segs = gimp_boundary_sort (raw_segs, num_raw, &num_groups);
  g_free (raw_segs);
  if (! use_segs || num_groups <= 0)
    {
      g_free (use_segs);
      return contours;
    }

  /* Decimate only after splitting loops. Global simplification can collapse
   * one-pixel islands to fewer than three vertices on complex selections. */
  num_use = num_raw + num_groups;
  while (idx < num_use && total_pts + 3 <= MAX_TOTAL_PTS)
    {
      gint start = idx;
      gint count = 0;
      GArray *xs;
      GArray *ys;
      guint   k;

      while (idx < num_use &&
             (use_segs[idx].x1 != -1 || use_segs[idx].y1 != -1 ||
              use_segs[idx].x2 != -1 || use_segs[idx].y2 != -1))
        {
          count++;
          idx++;
        }
      /* Advance past sentinel (-1,-1,-1,-1) */
      if (idx < num_use)
        idx++;

      num_groups--;
      if (count < 3)
        continue;

      /* Collect vertices and drop strictly collinear mid-edge points so
       * rectangles have 4 vertices, L-shapes have 6, and holes stay exact.
       */
      xs = g_array_sized_new (FALSE, FALSE, sizeof (gint), (guint) count);
      ys = g_array_sized_new (FALSE, FALSE, sizeof (gint), (guint) count);
      for (k = 0; k < (guint) count; k++)
        {
          gint px = use_segs[start + (gint) k].x1;
          gint py = use_segs[start + (gint) k].y1;
          gint prev_idx = (k == 0) ? (count - 1) : ((gint) k - 1);
          gint next_idx = ((gint) k + 1 == count) ? 0 : ((gint) k + 1);
          gint ax = use_segs[start + prev_idx].x1;
          gint ay = use_segs[start + prev_idx].y1;
          gint bx = use_segs[start + next_idx].x1;
          gint by = use_segs[start + next_idx].y1;
          gint64 cross = (gint64) (px - ax) * (gint64) (by - py) -
                         (gint64) (py - ay) * (gint64) (bx - px);
          if (cross != 0)
            {
              g_array_append_val (xs, px);
              g_array_append_val (ys, py);
            }
        }

      if (xs->len >= 3)
        {
          JsonArray *loop = json_array_new ();
          /* Reserve at least a triangle for every remaining island or hole,
           * sharing the rest proportionally across the remaining vertices. */
          gint remaining = MAX_TOTAL_PTS - total_pts;
          gint extra = MAX (0, remaining - 3 * (num_groups + 1));
          gint demand = MAX (1, count + num_use - idx - num_groups - 3 * (num_groups + 1));
          guint take = MIN (xs->len, 3u + (guint) ((guint64) (xs->len - 3) *
                                                   MIN (extra, demand) / demand));

          if (take < xs->len)
            doc->sel_contours_truncated = TRUE;
          for (k = 0; k < take; k++)
            {
              guint v = (guint64) k * xs->len / take;

              json_array_add_int_element (loop, g_array_index (xs, gint, v));
              json_array_add_int_element (loop, g_array_index (ys, gint, v));
              total_pts++;
            }
          json_array_add_array_element (contours, loop);
        }

      g_array_free (xs, TRUE);
      g_array_free (ys, TRUE);
    }

  if (idx < num_use)
    doc->sel_contours_truncated = TRUE;
  g_free (use_segs);
  return contours;
}

static void read_display_rect (Request *r, const GeglRectangle *rect, gdouble scale);
#define NC_PLATE "nc-print-plate-v1"
#include "gimp_next_channels.inc"

/* Shapes have an editable recipe on an ordinary raster layer. A pixel
 * edit must retire that recipe in the same undo group or the next style
 * change would silently replace the edited pixels. Only shapes need this
 * copy-on-write snapshot. An untouched target stays editable. */
static GeglBuffer *
capture_shape_pixels (GimpItem *item)
{
  if (! gimp_item_parasite_find (item, SHAPE_PARASITE_NAME)) return NULL;
  return gegl_buffer_dup (gimp_drawable_get_buffer (GIMP_DRAWABLE (item)));
}

static void
finish_shape_pixels (GimpItem *item, GeglBuffer *before)
{
  if (before && ! gimp_next_same_pixels (gimp_drawable_get_buffer (GIMP_DRAWABLE (item)), before, NULL))
    gimp_item_parasite_detach (item, SHAPE_PARASITE_NAME, TRUE);
}

static GeglBuffer *
begin_shape_edit (GimpItem *item, const gchar *label)
{
  GeglBuffer *before = capture_shape_pixels (item);
  if (before)
    gimp_image_undo_group_start (gimp_item_get_image (item), GIMP_UNDO_GROUP_DRAWABLE_MOD, label);
  return before;
}

static void
end_shape_edit (GimpItem *item, GeglBuffer *before)
{
  if (! before) return;
  finish_shape_pixels (item, before);
  gimp_image_undo_group_end (gimp_item_get_image (item));
  g_object_unref (before);
}

static gboolean snapshot (Request *r);
#include "gimp_next_layer_comps.inc"
#include "gimp_next_slices.h"

/* Keep Reselect outside the image channel list and XCF. Its private
 * channel changes buffers, never pixels in place. The regular drawable
 * undo object retains the previous buffer and counts it in the undo limit. */
static gboolean
can_reselect (Document *doc)
{
  return doc->last_selection && ! gimp_channel_is_empty (doc->last_selection);
}

static void
push_reselect_undo (Document *doc)
{
  gimp_image_undo_push (doc->image, GIMP_TYPE_DRAWABLE_MOD_UNDO,
                        GIMP_UNDO_DRAWABLE_MOD, "Reselect", GIMP_DIRTY_NONE,
                        "item", doc->last_selection, "copy-buffer", FALSE, NULL);
}

static void
remember_selection (Document    *doc,
                    GimpChannel *selection)
{
  GeglBuffer *buffer = gimp_drawable_get_buffer (GIMP_DRAWABLE (selection));
  g_autoptr (GeglBuffer) copy = gegl_buffer_dup (buffer);

  if (! doc->last_selection)
    doc->last_selection = g_object_ref_sink (gimp_channel_new (doc->image,
                                                               gegl_buffer_get_width (buffer),
                                                               gegl_buffer_get_height (buffer),
                                                               "Reselect", NULL));
  push_reselect_undo (doc);
  gimp_drawable_set_buffer (GIMP_DRAWABLE (doc->last_selection), FALSE, NULL, copy);
}

static void
resize_previous_selection (Document *doc,
                           gint      w,
                           gint      h,
                           gint      x,
                           gint      y)
{
  if (! can_reselect (doc)) return;
  push_reselect_undo (doc);
  gimp_item_resize (GIMP_ITEM (doc->last_selection), gimp_get_user_context (doc->image->gimp),
                    GIMP_FILL_TRANSPARENT, w, h, x, y);
}

/* Overlays, remembered selection and comp positions share the canvas
 * transform and history step with the artwork. */
typedef struct
{
  gboolean    grouped;
  GHashTable *origins;
  double      xx, xy, yx, yy;
} CanvasEdit;

static CanvasEdit
begin_canvas_edit (Document *doc, GimpUndoType group, gint w, gint h,
                   GimpInterpolationType interp, double xx, double xy,
                   double yx, double yy, double tx, double ty)
{
  GimpImage *image = doc->image;
  g_autoptr (JsonArray) old = document_list (image, NC_SLICES);
  g_autoptr (JsonArray) next = NULL;
  gboolean reselect = can_reselect (doc);
  CanvasEdit edit = { FALSE, comp_origins (image), xx, xy, yx, yy };

  if (json_array_get_length (old))
    next = nc_web_transform (old, gimp_image_get_width (image), gimp_image_get_height (image),
                             xx, xy, yx, yy, tx, ty);
  if (next && json_array_equal (old, next)) g_clear_pointer (&next, json_array_unref);
  if (! next && ! reselect && ! edit.origins) return edit;

  edit.grouped = gimp_image_undo_group_start (image, group, NULL);
  if (next) document_store (image, NC_SLICES, next, TRUE);
  if (reselect)
    {
      GimpItem *item = GIMP_ITEM (doc->last_selection);

      if (group == GIMP_UNDO_GROUP_IMAGE_CROP || group == GIMP_UNDO_GROUP_IMAGE_RESIZE)
        resize_previous_selection (doc, w, h, (gint) tx, (gint) ty);
      else if (group == GIMP_UNDO_GROUP_IMAGE_SCALE)
        {
          push_reselect_undo (doc);
          gimp_item_scale (item, w, h, 0, 0, interp, NULL);
        }
      else if (group == GIMP_UNDO_GROUP_IMAGE_FLIP || group == GIMP_UNDO_GROUP_IMAGE_ROTATE)
        {
          /* Use the same pixel permutations as the active selection. A
           * nearest-neighbor matrix still rounds 32-bit integer samples. */
          GimpDrawable *mask = GIMP_DRAWABLE (gimp_image_get_mask (image));
          GimpContext *context = gimp_get_user_context (image->gimp);
          GeglBuffer *input = gimp_drawable_get_buffer (GIMP_DRAWABLE (item));
          g_autoptr (GeglBuffer) output = NULL;
          GimpColorProfile *profile;
          gint x, y;

          if (group == GIMP_UNDO_GROUP_IMAGE_FLIP)
            output = gimp_drawable_transform_buffer_flip (mask, context, input, 0, 0,
                       xx < 0 ? GIMP_ORIENTATION_HORIZONTAL : GIMP_ORIENTATION_VERTICAL,
                       (xx < 0 ? w : h) * 0.5, FALSE, &profile, &x, &y);
          else
            output = gimp_drawable_transform_buffer_rotate (mask, context, input, 0, 0,
                       xx < 0 ? GIMP_ROTATE_DEGREES180 :
                       xy < 0 ? GIMP_ROTATE_DEGREES90 : GIMP_ROTATE_DEGREES270,
                       gimp_image_get_width (image) * 0.5, gimp_image_get_height (image) * 0.5,
                       FALSE, &profile, &x, &y);
          push_reselect_undo (doc);
          gimp_drawable_set_buffer (GIMP_DRAWABLE (item), FALSE, NULL, output);
        }
      else
        {
          GimpMatrix3 matrix = { { { xx, xy, tx }, { yx, yy, ty }, { 0, 0, 1 } } };
          GeglBuffer *input = gimp_drawable_get_buffer (GIMP_DRAWABLE (item));
          g_autoptr (GeglBuffer) output = gegl_buffer_new (GEGL_RECTANGLE (0, 0, w, h),
                                                          gegl_buffer_get_format (input));

          push_reselect_undo (doc);
          gimp_gegl_apply_transform (input, NULL, NULL, output, interp, &matrix);
          gimp_drawable_set_buffer (GIMP_DRAWABLE (item), FALSE, NULL, output);
        }
    }
  return edit;
}

static void
end_canvas_edit (GimpImage *image, CanvasEdit edit)
{
  if (edit.origins)
    {
      comp_transform_positions (image, edit.origins, edit.xx, edit.xy, edit.yx, edit.yy);
      g_hash_table_unref (edit.origins);
    }
  if (edit.grouped) gimp_image_undo_group_end (image);
}

static JsonArray *snapshot_slices (GimpImage *image);
#include "gimp_next_history_sources.inc"

static gboolean
snapshot (Request *r)
{
  Document         *doc = r->doc;
  GimpImage        *image = doc->image;
  JsonObject       *state = json_object_new ();
  JsonObject       *history = json_object_new ();
  JsonObject       *selection = json_object_new ();
  GimpChannel      *mask = gimp_image_get_mask (image);
  gboolean          empty = gimp_channel_is_empty (mask);
  gint              x = 0, y = 0, w = 0, h = 0;
  JsonObject       *compatibility = json_object_new ();
  const gchar      *precision = NULL;
  gdouble           resolution_x, resolution_y;

  gimp_enum_get_value (GIMP_TYPE_PRECISION, gimp_image_get_precision (image),
                       NULL, &precision, NULL, NULL);
  gimp_image_get_resolution (image, &resolution_x, &resolution_y);
  json_object_set_string_member (state, "document", doc->id);
  json_object_set_int_member (state, "incarnation", doc->incarnation);
  json_object_set_int_member (state, "revision", doc->revision);
  json_object_set_string_member (state, "path", doc->path);
  json_object_set_boolean_member (state, "imported", doc->imported);
  {
    GFile *imp_file = gimp_image_get_imported_file (image);
    json_object_set_string_member (state, "importedPath",
                                   imp_file && g_file_peek_path (imp_file)
                                     ? g_file_peek_path (imp_file)
                                     : "");
  }
  if (! empty)
    gimp_item_bounds (GIMP_ITEM (mask), &x, &y, &w, &h);
  json_object_set_boolean_member (selection, "empty", empty);
  json_object_set_boolean_member (selection, "canReselect", can_reselect (doc));
  set_rect (selection, x, y, w, h);
  if (! empty && w > 0 && h > 0)
    {
      if (! doc->sel_contours_valid)
        {
          doc->sel_contours = snapshot_selection_contours (doc, mask, x, y, w, h);
          doc->sel_contours_valid = TRUE;
        }
      json_object_set_array_member (selection, "contours", json_array_ref (doc->sel_contours));
      if (doc->sel_contours_truncated)
        json_object_set_boolean_member (selection, "contoursTruncated", TRUE);
    }
  json_object_set_object_member (state, "selection", selection);
  json_object_set_array_member (state, "alphaChannels", snapshot_channels (image));
  json_object_set_array_member (state, "typeStyles", snapshot_styles (image));
  {
    JsonArray *guides = json_array_new ();
    GList *it;
    for (it = gimp_image_get_guides (image); it; it = it->next)
      if (!gimp_guide_is_custom (it->data))
        {
          JsonObject *g = json_object_new ();
          json_object_set_string_member (g, "axis", gimp_guide_get_orientation (it->data) == GIMP_ORIENTATION_HORIZONTAL ? "h" : "v");
          json_object_set_int_member (g, "pos", gimp_guide_get_position (it->data));
          json_array_add_object_element (guides, g);
        }
    json_object_set_array_member (state, "guides", guides);
  }
  json_object_set_array_member (state, "webSlices", snapshot_slices (image));
  json_object_set_array_member (state, "layerComps", snapshot_comps (image));
  json_object_set_array_member (state, "historySnapshots", history_source_list (doc));
  json_object_set_string_member (state, "name", doc->name);
  json_object_set_int_member (state, "width", gimp_image_get_width (image));
  json_object_set_int_member (state, "height", gimp_image_get_height (image));
  json_object_set_double_member (state, "resolutionX", resolution_x);
  json_object_set_double_member (state, "resolutionY", resolution_y);
  json_object_set_string_member (state, "precision", precision);
  json_object_set_object_member (state, "colorProfile", snapshot_color_profile (image));
  /* dirtyCount is GIMP's signed distance from the saved undo position.
   * Content locks and filter visibility have never pushed protocol v1 undo.
   * Keep them separate so they cannot cancel a negative undo distance.
   */
  json_object_set_boolean_member (state, "dirty", doc->metadata_dirty || gimp_image_is_dirty (image));
  json_object_set_int_member (state, "dirtyCount", GIMP_IMAGE_GET_PRIVATE (image)->dirty);
  json_object_set_array_member (state, "warnings", json_array_ref (doc->open_warnings));
  json_object_set_boolean_member (compatibility, "protectedOpen", doc->protected_open);
  json_object_set_boolean_member (compatibility, "canDisplayFaithfully", doc->faithful);
  json_object_set_array_member (compatibility, "issues", json_array_ref (doc->issues));
  json_object_set_object_member (state, "compatibility", compatibility);
  snapshot_stack (history, gimp_image_get_undo_stack (image), FALSE);
  snapshot_stack (history, gimp_image_get_redo_stack (image), TRUE);
  json_object_set_object_member (state, "history", history);
  json_object_set_array_member (state, "paths", snapshot_paths (image));
  json_object_set_array_member (state, "layers", snapshot_layers (gimp_image_get_layers (image)));
  json_object_set_object_member (r->data, "snapshot", state);
  return TRUE;
}

/* The writer always produces RGB. Gray inputs are converted to sRGB. */
static GimpColorProfile *
psd_color_profile (GimpImage *image)
{
  GimpColorProfile *profile = gimp_image_get_color_profile (image);

  if (gimp_image_get_base_type (image) == GIMP_GRAY)
    return gimp_babl_get_builtin_color_profile (GIMP_RGB, GIMP_TRC_NON_LINEAR);
  return profile ? profile : gimp_image_get_builtin_color_profile (image);
}

/* Only the layered exporter requests the binary ICC | TIFF EXIF | UTF-8 XMP
 * payload. Ordinary snapshots stay small and never include private metadata. */
static gboolean
snapshot_query (Request *r)
{
  GimpImage          *image = r->doc->image;
  GimpColorProfile   *profile;
  GExiv2Metadata     *meta;
  const guint8       *icc;
  g_autoptr (GBytes)  exif = NULL;
  g_autofree gchar   *xmp = NULL;
  gsize               icc_len = 0, exif_len = 0, xmp_len = 0;
  gboolean            export_metadata = FALSE, linear = FALSE;
  g_autoptr (GimpColorProfile) linear_profile = NULL;

  if (json_object_has_member (r->args, "psdMetadata") &&
      ! get_bool (r->args, "psdMetadata", &export_metadata))
    return invalid (r, "psdMetadata");
  if (! export_metadata)
    return snapshot (r);
  if (r->doc->interaction || (r->doc->mode_preview_baselines &&
                              g_hash_table_size (r->doc->mode_preview_baselines) > 0))
    return fail (r, "BUSY_INTERACTION", "Finish the active interaction first", r->doc->id);

  profile = psd_color_profile (image);
  if (json_object_has_member (r->args, "psdProof"))
    {
      gboolean proof;
      GimpColorProfile *sim = gimp_image_get_simulation_profile (image);
      if (! get_bool (r->args, "psdProof", &proof)) return invalid (r, "psdProof");
      if (proof && sim && gimp_color_profile_is_cmyk (sim)) profile = sim;
    }
  if (json_object_has_member (r->args,"psdLinear") && ! get_bool (r->args,"psdLinear",&linear))
    return invalid (r,"psdLinear");
  if (linear && ! gimp_color_profile_is_linear (profile))
    {
      linear_profile = gimp_color_profile_new_linear_from_color_profile (profile);
      if (! linear_profile) return fail (r,"FAILED","Cannot create a linear RGB profile","psdMetadata");
      profile = linear_profile;
    }
  icc = profile ? gimp_color_profile_get_icc_profile (profile, &icc_len) : NULL;
  if (! icc || ! icc_len)
    return fail (r, "FAILED", "Cannot encode the document color profile", "psdMetadata");

  meta = GEXIV2_METADATA (gimp_image_get_metadata (image));
  if (meta && gexiv2_metadata_has_exif (meta))
    {
      exif = gexiv2_metadata_get_exif_data (meta, GEXIV2_BYTE_ORDER_LITTLE, NULL);
      if (! exif || !(exif_len = g_bytes_get_size (exif)))
        return fail (r, "FAILED", "Cannot encode EXIF metadata", "psdMetadata");
    }
  if (meta && gexiv2_metadata_has_xmp (meta))
    {
#if GEXIV2_CHECK_VERSION(0,16,0)
      xmp = gexiv2_metadata_generate_xmp_packet (meta, GEXIV2_USE_COMPACT_FORMAT, 0, NULL);
#else
      xmp = gexiv2_metadata_try_generate_xmp_packet (meta, GEXIV2_USE_COMPACT_FORMAT, 0, NULL);
#endif
      if (! xmp || !(xmp_len = strlen (xmp)))
        return fail (r, "FAILED", "Cannot encode XMP metadata", "psdMetadata");
    }
  if (icc_len > MAX_BINARY || exif_len > MAX_BINARY - icc_len ||
      xmp_len > MAX_BINARY - icc_len - exif_len)
    return fail (r, "FRAME_TOO_LARGE", "PSD metadata exceeds 32 MiB", "psdMetadata");

  r->length = icc_len + exif_len + xmp_len;
  r->pixels = g_malloc (r->length);
  memcpy (r->pixels, icc, icc_len);
  if (exif_len)
    memcpy (r->pixels + icc_len, g_bytes_get_data (exif, NULL), exif_len);
  if (xmp_len)
    memcpy (r->pixels + icc_len + exif_len, xmp, xmp_len);
  json_object_set_int_member (r->data, "iccLength", icc_len);
  json_object_set_int_member (r->data, "exifLength", exif_len);
  return snapshot (r);
}

void
flush_projection (GimpImage *image)
{
  gimp_image_flush (image);
  gimp_pickable_flush (GIMP_PICKABLE (gimp_image_get_projection (image)));
}

static void
finish_damage (Request *r,
               GArray  *damage)
{
  GimpImage     *image = r->doc->image;
  GeglRectangle   bounds = { 0, 0, gimp_image_get_width (image), gimp_image_get_height (image) };
  cairo_region_t *region = cairo_region_create ();
  JsonArray      *rects = json_array_new ();
  guint           i;
  gint            j;

  /* Projection updates can be deferred until the pickable is flushed. */
  flush_projection (image);
  gimp_next_damage_stop (image, damage);
  for (i = 0; i < damage->len; i++)
    {
      GimpNextDamage *entry = &g_array_index (damage, GimpNextDamage, i);
      GeglRectangle   rect;

      if (gegl_rectangle_intersect (&rect, &entry->rect, &bounds))
        {
          cairo_rectangle_int_t clipped = { rect.x, rect.y, rect.width, rect.height };

          cairo_region_union_rectangle (region, &clipped);
        }
    }
  g_array_unref (damage);

  for (j = 0; j < cairo_region_num_rectangles (region); j++)
    {
      cairo_rectangle_int_t rect;
      JsonObject           *object = json_object_new ();

      cairo_region_get_rectangle (region, j, &rect);
      set_rect (object, rect.x, rect.y, rect.width, rect.height);
      json_array_add_object_element (rects, object);
    }
  cairo_region_destroy (region);
  json_object_set_array_member (r->data, "dirtyRegions", rects);
}

static gboolean
histogram (Request *r)
{
  static const gchar * const names[] = { "red", "green", "blue", "value" };
  GimpImage   *image = r->doc->image;
  GimpLayer   *layer = NULL;
  const gchar *scope = optional_string (r->args, "scope", "merged");
  const gchar *precision = NULL;
  gint64       bins = 64;
  guint64      counts[4][256] = { { 0 } };
  guint64      total;
  gint         c, i;

  if (json_object_has_member (r->args, "bins") &&
      (! get_int (r->args, "bins", &bins) || bins < 16 || bins > 256))
    return invalid (r, "bins");
  if (g_strcmp0 (scope, "layer") == 0)
    {
      layer = lookup_layer (r, "layerId");
      if (! layer)
        return FALSE;
    }
  else if (g_strcmp0 (scope, "merged") != 0)
    return invalid (r, "scope");
  total = gimp_next_histogram (image, layer, bins, counts);
  gimp_enum_get_value (GIMP_TYPE_PRECISION, gimp_image_get_precision (image),
                       NULL, &precision, NULL, NULL);
  json_object_set_string_member (r->data, "precision", precision);
  json_object_set_string_member (r->data, "scope", scope);
  json_object_set_int_member (r->data, "bins", bins);
  json_object_set_int_member (r->data, "pixelCount", total);
  for (c = 0; c < 4; c++)
    {
      JsonArray *array = json_array_new ();

      for (i = 0; i < bins; i++)
        json_array_add_int_element (array, counts[c][i]);
      json_object_set_array_member (r->data, names[c], array);
    }
  return TRUE;
}

static gboolean
sample_color (Request *r)
{
  JsonObject  *args = r->args;
  GimpImage   *image = r->doc->image;
  GimpLayer   *layer = NULL;
  const gchar *scope = optional_string (args, "scope", "merged");
  const gchar *precision = NULL;
  gint64       x, y, radius = 0;
  JsonArray   *rgba, *rgb8;
  gfloat       document[4], srgb[4];
  gint         bytes[4];
  gboolean     outside = FALSE;
  gchar        hex[8];
  guint        i;

  if (! get_int (args, "x", &x) || x < 0 || x >= gimp_image_get_width (image))
    return invalid (r, "x");
  if (! get_int (args, "y", &y) || y < 0 || y >= gimp_image_get_height (image))
    return invalid (r, "y");
  if (json_object_has_member (args, "radius") &&
      (! get_int (args, "radius", &radius) || radius < 0 || radius > GIMP_NEXT_MAX_SAMPLE_RADIUS))
    return invalid (r, "radius");
  if (g_strcmp0 (scope, "layer") == 0)
    {
      layer = lookup_layer (r, "layerId");
      if (! layer)
        return FALSE;
    }
  else if (g_strcmp0 (scope, "merged") != 0)
    return invalid (r, "scope");

  gimp_next_sample_color (image, layer, x, y, radius, document, srgb);
  rgba = json_array_new ();
  rgb8 = json_array_new ();
  for (i = 0; i < 4; i++)
    {
      /* Test the unbounded RGB result before display clipping. Ignore
       * small matrix/TRC rounding errors and never test alpha for gamut.
       */
      if (i < 3 && (srgb[i] < -0.001f || srgb[i] > 1.001f))
        outside = TRUE;
      bytes[i] = round (255.0 * CLAMP (srgb[i], 0.0, 1.0));
      json_array_add_double_element (rgba, document[i]);
      json_array_add_int_element (rgb8, bytes[i]);
    }
  g_snprintf (hex, sizeof (hex), "#%02x%02x%02x", bytes[0], bytes[1], bytes[2]);
  gimp_enum_get_value (GIMP_TYPE_PRECISION, gimp_image_get_precision (image),
                       NULL, &precision, NULL, NULL);
  json_object_set_int_member (r->data, "x", x);
  json_object_set_int_member (r->data, "y", y);
  json_object_set_string_member (r->data, "scope", scope);
  json_object_set_int_member (r->data, "radius", radius);
  json_object_set_array_member (r->data, "documentRgba", rgba);
  json_object_set_array_member (r->data, "srgb8", rgb8);
  json_object_set_string_member (r->data, "srgbHex", hex);
  json_object_set_boolean_member (r->data, "outOfGamut", outside);
  json_object_set_object_member (r->data, "profile", snapshot_color_profile (image));
  json_object_set_string_member (r->data, "precision", precision);
  return TRUE;
}

/* Tagged PSD pixels must use the same primaries and transfer curve as the ICC. */
static const Babl *
psd_rgba_format (GimpImage *image,
                 gint64     depth)
{
  gboolean linear = gimp_color_profile_is_linear (psd_color_profile (image));
  const Babl *space = gimp_image_get_base_type (image) == GIMP_GRAY
                      ? NULL : gimp_image_get_layer_space (image);

  if (depth == 32) return babl_format_with_space ("RGBA float",space);
  if (linear)
    return babl_format_with_space (depth == 16 ? "RGBA u16" : "RGBA u8", space);
  return babl_format_with_space (depth == 16 ? "R'G'B'A u16" : "R'G'B'A u8", space);
}

/* A small output tile can require compositing millions of source pixels.
 * Retain at most 60 ordinary RGBA8 fit tiles (15 MiB across all tabs).
 * A 4K image uses 57 across the four zoom tiers from 1/2 to 1/16.
 * Mutations, including previews without a revision change, drop them in
 * dispatch. Keep deep pixels and PSD data out of the display cache. */
typedef struct
{
  GimpImage     *image;
  GeglRectangle  rect;
  gdouble        scale;
  guchar         pixels[];
} FitTile;

static void
read_display_rect (Request             *r,
                   const GeglRectangle *rect,
                   gdouble              scale)
{
  /* read_rect publishes the reply length only after a successful read.
   * Display tiles are always tightly packed RGBA8, even on a cache hit. */
  const gsize bytes = (gsize) rect->width * rect->height * 4;
  GQueue    *tiles = &r->worker->fit_tiles;
  GimpImage *image = r->doc->image;
  gboolean   cache = scale <= 0.5 && rect->width <= 256 && rect->height <= 256;

  if (cache)
    for (GList *it = tiles->head; it; it = it->next)
      {
        FitTile *tile = it->data;

        if (tile->image == image && tile->scale == scale && gegl_rectangle_equal (&tile->rect, rect))
          {
            memcpy (r->pixels, tile->pixels, bytes);
            g_queue_unlink (tiles, it);
            g_queue_push_head_link (tiles, it);
            return;
          }
      }

  gimp_next_projection_read_rgba8_scaled (image, rect, scale, r->pixels, rect->width * 4);
  if (cache)
    {
      FitTile *tile;

      if (tiles->length >= 60)
        g_free (g_queue_pop_tail (tiles));
      tile = g_malloc (sizeof (*tile) + bytes);
      tile->image = image;
      tile->rect = *rect;
      tile->scale = scale;
      memcpy (tile->pixels, r->pixels, bytes);
      g_queue_push_head (tiles, tile);
    }
}

static gboolean
read_rect (Request *r)
{
  GimpImage     *image = r->doc->image;
  gint64         x, y, width, height;
  gint64         bit_depth = 8;
  gdouble        scale = 1.0;
  gint           right, bottom;
  GeglRectangle  rect;
  guint64        length;
  gsize          bpp;
  gboolean       psd = FALSE;

  if (json_object_has_member (r->args, "psd") && ! get_bool (r->args, "psd", &psd))
    return invalid (r, "psd");
  if (! get_int (r->args, "x", &x) || ! get_int (r->args, "y", &y) ||
      ! get_int (r->args, "width", &width) || ! get_int (r->args, "height", &height) ||
      x < G_MININT || x > G_MAXINT || y < G_MININT || y > G_MAXINT ||
      width <= 0 || width > G_MAXINT || height <= 0 || height > G_MAXINT)
    return invalid (r, "rect");
  if (json_object_has_member (r->args, "scale") &&
      (! get_number (r->args, "scale", &scale) || scale <= 0.05 || scale > 1.0))
    return invalid (r, "scale");
  if (json_object_has_member (r->args, "bitDepth") &&
      (! get_int (r->args, "bitDepth", &bit_depth) || (bit_depth != 8 && bit_depth != 16 && !(psd && bit_depth == 32))))
    return invalid (r, "bitDepth");

  /* Clip both endpoints in output space, using 64-bit sums before narrowing.
   * A completely clipped request has an empty payload.
   */
  right = ceil (gimp_image_get_width (image) * scale);
  bottom = ceil (gimp_image_get_height (image) * scale);
  rect.x = CLAMP (x, 0, right);
  rect.y = CLAMP (y, 0, bottom);
  rect.width = CLAMP (x + width, 0, right) - rect.x;
  rect.height = CLAMP (y + height, 0, bottom) - rect.y;
  bpp = bit_depth / 2;
  length = (guint64) rect.width * rect.height * bpp;
  if (length > MAX_BINARY)
    return fail (r, "FRAME_TOO_LARGE", "RGBA projection data exceeds 32 MiB", "rect");

  if (length)
    {
      JsonNode *view = json_object_get_member (r->args, "maskView");

      r->pixels = g_malloc (length);
      if (view && ! JSON_NODE_HOLDS_NULL (view))
        {
          if (psd)
            return invalid (r, "maskView");
          if (! render_mask_view (r, view, &rect, scale, bit_depth))
            return FALSE;
        }
      else if (psd || bit_depth == 16)
        {
          const Babl *format = psd ? psd_rgba_format (image, bit_depth) :
                                     babl_format ("R'G'B'A u16");
          gimp_next_projection_read_pixels (image, &rect, scale, format,
                                            r->pixels, rect.width * (gint) bpp);
        }
      else
        read_display_rect (r, &rect, scale);
      r->length = length;
    }

  set_rect (r->data, rect.x, rect.y, rect.width, rect.height);
  json_object_set_int_member (r->data, "stride", rect.width * (gint) bpp);
  json_object_set_double_member (r->data, "scale", scale);
  json_object_set_string_member (r->data, "format", bit_depth == 32 ? "RGBA32F" : (bit_depth == 16) ? "RGBA16" : "RGBA8");
  json_object_set_int_member (r->data, "revision", r->doc->revision);
  return TRUE;
}

static gboolean
read_thumbnail (Request *r)
{
  GimpLayer    *layer = lookup_layer (r, "layerId");
  GimpItem     *item;
  GeglBuffer   *buffer;
  GeglRectangle rect = { 0, 0, 0, 0 };
  gint64        limit = 56;
  gint          width, height;
  gdouble       scale;

  if (! layer)
    return FALSE;
  item = component (r, layer);
  if (! item)
    return FALSE;
  if (json_object_has_member (r->args, "maxSize") && ! get_int (r->args, "maxSize", &limit))
    return invalid (r, "maxSize");
  limit = CLAMP (limit, 8, 128);

  /* Read in drawable coordinates. A group's pixels come from its own
   * projection, which may still have pending updates even when hidden.
   */
  width = gimp_item_get_width (item);
  height = gimp_item_get_height (item);
  scale = MIN (1.0, (gdouble) limit / MAX (width, height));
  rect.width = MAX (1, (gint) round (width * scale));
  rect.height = MAX (1, (gint) round (height * scale));
  scale = MIN ((gdouble) rect.width / width, (gdouble) rect.height / height);
  gimp_pickable_flush (GIMP_PICKABLE (item));
  buffer = gimp_pickable_get_buffer (GIMP_PICKABLE (item));
  if (! buffer)
    return fail (r, "FAILED", "Cannot read drawable", "component");

  r->length = rect.width * rect.height * 4;
  r->pixels = g_malloc (r->length);
  gegl_buffer_get (buffer, &rect, scale, babl_format ("R'G'B'A u8"),
                   r->pixels, rect.width * 4, GEGL_ABYSS_CLAMP);

  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  json_object_set_string_member (r->data, "component", get_string (r->args, "component"));
  json_object_set_int_member (r->data, "width", rect.width);
  json_object_set_int_member (r->data, "height", rect.height);
  json_object_set_int_member (r->data, "stride", rect.width * 4);
  json_object_set_string_member (r->data, "format", "RGBA8");
  json_object_set_int_member (r->data, "revision", r->doc->revision);
  return TRUE;
}

static void
clear_opacity_targets (Document *doc,
                       gboolean  restore_baselines)
{
  guint i;

  if (! doc->opacity_targets)
    return;
  for (i = 0; i < doc->opacity_targets->len; i++)
    {
      OpacityTarget *t = &g_array_index (doc->opacity_targets, OpacityTarget, i);
      if (restore_baselines && t->layer && gimp_item_is_attached (GIMP_ITEM (t->layer)))
        gimp_layer_set_opacity (t->layer, t->baseline, FALSE);
      g_clear_object (&t->layer);
    }
  g_clear_pointer (&doc->opacity_targets, g_array_unref);
  if (restore_baselines && doc->image)
    gimp_image_flush (doc->image);
}

typedef struct
{
  GimpLayerMode          mode;
  GimpLayerColorSpace    blend_space;
  GimpLayerColorSpace    composite_space;
  GimpLayerCompositeMode composite_mode;
} ModeBaseline;

/* Changing mode resets all three compositing properties to AUTO. */
static void
restore_mode_baseline (GimpLayer          *layer,
                       const ModeBaseline *base)
{
  gimp_layer_set_mode (layer, base->mode, FALSE);
  gimp_layer_set_blend_space (layer, base->blend_space, FALSE);
  gimp_layer_set_composite_space (layer, base->composite_space, FALSE);
  gimp_layer_set_composite_mode (layer, base->composite_mode, FALSE);
}

static void
set_layer_mode_preserving_clip (GimpLayer     *layer,
                                GimpLayerMode  mode,
                                gboolean       push_undo,
                                gboolean       already_grouped)
{
  GimpLayerCompositeMode prev_comp = gimp_layer_get_composite_mode (layer);
  gboolean               restore_clip = (prev_comp == GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP);
  GimpImage             *image = gimp_item_get_image (GIMP_ITEM (layer));

  if (push_undo && restore_clip && ! already_grouped && image)
    gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_ITEM_PROPERTIES, "Set layer blend mode");
  gimp_layer_set_mode (layer, mode, push_undo);
  if (restore_clip && gimp_layer_get_composite_mode (layer) != prev_comp)
    gimp_layer_set_composite_mode (layer, prev_comp, push_undo);
  if (push_undo && restore_clip && ! already_grouped && image)
    gimp_image_undo_group_end (image);
}

static void
clear_mode_preview_baselines (Document *doc,
                              gboolean  restore)
{
  if (! doc->mode_preview_baselines)
    return;
  if (restore && doc->image)
    {
      GHashTableIter iter;
      gpointer       key, val;

      g_hash_table_iter_init (&iter, doc->mode_preview_baselines);
      while (g_hash_table_iter_next (&iter, &key, &val))
        {
          gint      id = GPOINTER_TO_INT (key);
          GimpItem *item = id ? gimp_item_get_by_id (doc->image->gimp, id) : NULL;

          if (GIMP_IS_LAYER (item) &&
              gimp_item_get_image (item) == doc->image &&
              gimp_item_is_attached (item))
            restore_mode_baseline (GIMP_LAYER (item), val);
        }
    }
  g_hash_table_remove_all (doc->mode_preview_baselines);
}

void
cancel_interaction (Document *doc)
{
  clear_mode_preview_baselines (doc, TRUE);
  clear_opacity_targets (doc, TRUE);
  g_clear_pointer (&doc->opacity, gimp_next_opacity_cancel);
  doc->opacity_layer = NULL;
  doc->opacity_updated = FALSE;
  g_clear_pointer (&doc->paint, gimp_next_paint_cancel);
  doc->paint_drawable = NULL;
  g_clear_pointer (&doc->paint_color, g_free);
  g_clear_pointer (&doc->paint_extra.mask, g_bytes_unref);
  if (doc->preview)
    {
      gimp_next_filter_preview_abort (doc->preview);
      g_clear_object (&doc->preview);
    }
  g_clear_pointer (&doc->interaction, g_free);
}

/* GimpImage emits mask-changed on flush for selection changes, including undo. */
static void
invalidate_selection_contours (GimpImage *image,
                               Document  *doc)
{
  gimp_next_restore_mask_coverage (GIMP_DRAWABLE (gimp_image_get_mask (image)));
  doc->sel_contours_valid = FALSE;
  g_clear_pointer (&doc->sel_contours, json_array_unref);
}

static void
free_document (gpointer data)
{
  Document *doc = data;

  clear_mode_preview_baselines (doc, FALSE);
  g_clear_pointer (&doc->mode_preview_baselines, g_hash_table_unref);
  cancel_interaction (doc);
  g_clear_object (&doc->last_selection);
  g_clear_pointer (&doc->history_sources, g_ptr_array_unref);
  g_signal_handler_disconnect (doc->image, doc->mask_changed_handler);
  g_clear_pointer (&doc->sel_contours, json_array_unref);
  /* gimp->images is weak. The last unref also disconnects the image there. */
  g_object_unref (doc->image);
  json_array_unref (doc->open_warnings);
  json_array_unref (doc->issues);
  g_free (doc->name);
  g_free (doc->path);
  g_free (doc->id);
  g_free (doc);
}

static void sync_clipping_masks (GimpImage *image);

static void compact_open (Request *r, gboolean oversized);

/* A flip or rotation can move an offset layer away from the canvas edge.
 * Native drawable updates sometimes cover only its new position, leaving
 * old pixels in the projection and in the tiles sent to the desktop.
 * The group event covers the initial edit, undo, redo and history jumps.
 */
static void
invalidate_transformed_canvas (GimpImage     *image,
                               GimpUndoEvent  event,
                               GimpUndo      *undo,
                               gpointer       user_data)
{
  if ((event == GIMP_UNDO_EVENT_UNDO_PUSHED ||
       event == GIMP_UNDO_EVENT_UNDO || event == GIMP_UNDO_EVENT_REDO) &&
      undo && (undo->undo_type == GIMP_UNDO_GROUP_IMAGE_FLIP ||
               undo->undo_type == GIMP_UNDO_GROUP_IMAGE_ROTATE))
    gimp_projectable_invalidate (GIMP_PROJECTABLE (image), 0, 0,
                                 gimp_image_get_width (image),
                                 gimp_image_get_height (image));
}

static gboolean
register_document (Request     *r,
                   GimpImage   *image,
                   const gchar *name,
                   gboolean     has_file_path,
                   gboolean     compact)
{
  Worker          *worker = r->worker;
  GimpNextSession *session = worker->session;
  Document        *doc;
  guint            i;

  nc_cache_import_legacy (image);
  doc = g_new0 (Document, 1);
  doc->image = image;
  doc->metadata_dirty = str_eq (r->command, "document.duplicate") ||
                        (str_eq (r->command, "document.open") && ! has_file_path);
  doc->mask_changed_handler = g_signal_connect (image, "mask-changed",
                                                G_CALLBACK (invalidate_selection_contours), doc);
  g_signal_connect (image, "undo-event", G_CALLBACK (invalidate_transformed_canvas), NULL);
  doc->imported = gimp_image_get_imported_file (image) != NULL;
  doc->incarnation = ++worker->next_document;
  doc->id = g_strdup_printf ("doc-%" G_GUINT64_FORMAT, doc->incarnation);
  doc->name = g_path_get_basename (name);
  doc->path = g_strdup (has_file_path ? name : "");
  doc->open_warnings = json_array_new ();
  doc->issues = json_array_new ();
  doc->faithful = TRUE;
  for (i = 0; i < gimp_next_session_get_warning_count (session); i++)
    record_open_warning (doc, gimp_next_session_get_warning (session, i));
  gimp_next_session_clear_warnings (session);

  /* Sync Photoshop-style base-layer clipping masks before initial projection flush. */
  sync_clipping_masks (image);

  /* Drain the initial invalidation before recording the first edit. */
  flush_projection (image);
  g_hash_table_insert (worker->documents, doc->id, doc);
  r->doc = doc;
  r->registered = TRUE;
  json_object_set_string_member (r->data, "document", doc->id);
  json_object_set_int_member (r->data, "incarnation", doc->incarnation);
  json_object_set_int_member (r->data, "revision", doc->revision);
  if (compact)
    compact_open (r, FALSE);
  else
    snapshot (r);
  return TRUE;
}

static gboolean
open_document (Request *r)
{
  GimpNextSession *session = r->worker->session;
  const gchar     *path = get_string (r->args, "path");
  GError          *error = NULL;
  GimpImage       *image;
  gboolean         compact = FALSE;
  gboolean         as_copy = FALSE;

  if (json_object_has_member (r->args, "asCopy") &&
      (! str_eq (r->command, "document.open") || ! get_bool (r->args, "asCopy", &as_copy)))
    return invalid (r, "asCopy");
  if (json_object_has_member (r->args, "compact") &&
      ! get_bool (r->args, "compact", &compact))
    return invalid (r, "compact");

  if (! path || ! *path)
    return invalid (r, "path");

  gimp_next_session_clear_warnings (session);
  if (str_eq (r->command, "document.importImage"))
    image = gimp_next_import_image (session, path, &error);
  else
    image = gimp_next_open_xcf (session, path, &error);
  if (! image)
    return native_error (r, error, "path");
  if (as_copy)
    {
      gimp_image_set_file (image, NULL);
      gimp_image_set_imported_file (image, NULL);
      gimp_image_set_exported_file (image, NULL);
    }
  return register_document (r, image, path, ! as_copy && str_eq (r->command, "document.open"), compact);
}

static gboolean
create_document (Request *r)
{
  JsonObject      *args = r->args;
  GimpNextSession *session = r->worker->session;
  const gchar     *name = optional_string (args, "name", "Untitled.xcf");
  const gchar     *nick = optional_string (args, "precision", "u8-non-linear");
  const gchar     *background = optional_string (args, "background", "transparent");
  gint64           width, height;
  gint             precision;
  gdouble          x = 300.0, y = 300.0;
  GimpImage       *image;

  if (! name || ! *name)
    return invalid (r, "name");
  if (! get_int (args, "width", &width) || width < 1 || width > 32768)
    return invalid (r, "width");
  if (! get_int (args, "height", &height) || height < 1 || height > 32768)
    return invalid (r, "height");
  if (json_object_has_member (args, "resolutionX") &&
      (! get_number (args, "resolutionX", &x) || x < 1.0 || x > 2400.0))
    return invalid (r, "resolutionX");
  if (json_object_has_member (args, "resolutionY") &&
      (! get_number (args, "resolutionY", &y) || y < 1.0 || y > 2400.0))
    return invalid (r, "resolutionY");
  if (! enum_by_nick (GIMP_TYPE_PRECISION, nick, &precision) ||
      (precision != GIMP_PRECISION_U8_NON_LINEAR && precision != GIMP_PRECISION_U16_NON_LINEAR &&
       precision != GIMP_PRECISION_U16_LINEAR && precision != GIMP_PRECISION_HALF_LINEAR &&
       precision != GIMP_PRECISION_FLOAT_LINEAR))
    return invalid (r, "precision");
  if (! valid_fill (background) && ! valid_hex (background))
    return invalid (r, "background");

  gimp_next_session_clear_warnings (session);
  image = gimp_next_create_image (session, width, height, precision, x, y, background);
  if (! image)
    return fail (r, "FAILED", "Cannot create image", "document");

  /* Save Copy checks the native image's file. A display name is never a path. */
  return register_document (r, image, name, FALSE, FALSE);
}

/* Never send a truncated path that could be mistaken for a destination.
 * Budget for JSON escaping even for control characters in imported names. */
static const gchar *
bounded_label (const gchar *value,
               gsize        budget)
{
  const guchar *p = (const guchar *) value;

  if (! p)
    return "";
  for (; *p; p++)
    {
      gsize cost = *p < 32 ? 6 : (*p == '"' || *p == '\\') ? 2 : 1;

      if (cost > budget)
        return "";
      budget -= cost;
    }
  return value;
}

static void
compact_state (Request    *r,
               JsonObject *state)
{
  Document  *doc = r->doc;
  GimpImage  *image = doc->image;
  JsonObject *history = json_object_new ();

  json_object_set_string_member (state, "document", doc->id);
  json_object_set_int_member (state, "incarnation", doc->incarnation);
  json_object_set_string_member (state, "session", r->worker->session_id);
  json_object_set_int_member (state, "revision", doc->revision);
  json_object_set_boolean_member (state, "dirty", doc->metadata_dirty || gimp_image_is_dirty (image));
  json_object_set_boolean_member (state, "protectedOpen", doc->protected_open);
  json_object_set_boolean_member (state, "canDisplayFaithfully", doc->faithful);
  {
    JsonArray *summaries = json_array_new ();
    guint      count = json_array_get_length (doc->issues);

    json_object_set_int_member (state, "compatibilityIssueCount", count);
    for (guint i = 0; i < MIN (count, 3u); i++)
      {
        JsonObject *issue = json_array_get_object_element (doc->issues, i);
        const gchar *summary = bounded_label (get_string (issue, "summary"), 200);

        json_array_add_string_element (summaries, *summary ? summary : "Compatibility issue");
      }
    json_object_set_array_member (state, "compatibilitySummaries", summaries);
  }
  json_object_set_string_member (state, "path", bounded_label (doc->path, 1024));
  if (doc->imported)
    {
      GFile *source = gimp_image_get_imported_file (image);

      json_object_set_boolean_member (state, "imported", TRUE);
      json_object_set_string_member (state, "importedPath",
                                     bounded_label (source ? g_file_peek_path (source) : NULL, 1024));
    }
  json_object_set_string_member (state, "name", bounded_label (doc->name, 320));
  json_object_set_int_member (state, "width", gimp_image_get_width (image));
  json_object_set_int_member (state, "height", gimp_image_get_height (image));
  json_object_set_int_member (history, "undoDepth", gimp_undo_stack_get_depth (gimp_image_get_undo_stack (image)));
  json_object_set_int_member (history, "redoDepth", gimp_undo_stack_get_depth (gimp_image_get_redo_stack (image)));
  json_object_set_object_member (state, "history", history);
}

static void
compact_open (Request  *r,
              gboolean  oversized)
{
  JsonObject *state = json_object_new ();
  JsonArray  *warnings = json_array_new ();

  /* Never echo unbounded import warnings, layer names or damage here. */
  json_object_unref (r->data);
  r->data = json_object_new ();
  compact_state (r, state);
  if (oversized)
    json_array_add_string_element (warnings, "Layer metadata exceeds the response size or nesting limit. Canvas, save, export and recovery remain available.");
  json_object_set_boolean_member (r->data, "compact", TRUE);
  json_object_set_object_member (r->data, "state", state);
  json_object_set_array_member (r->data, "warnings", warnings);
}

static gboolean
state_query (Request *r)
{
  compact_state (r, r->data);
  return TRUE;
}

static void
save_ack (Request  *r,
          gboolean  compact)
{
  json_object_set_int_member (r->data, "savedRevision", r->doc->revision);
  if (compact)
    {
      JsonObject *state = json_object_new ();

      json_object_remove_member (r->data, "snapshot");
      compact_state (r, state);
      json_object_set_object_member (r->data, "state", state);
    }
  else
    snapshot (r);
}

static gboolean
check_save_revision (Request *r)
{
  gint64 expected;

  if (json_object_has_member (r->args, "expectedRevision"))
    {
      if (! get_int (r->args, "expectedRevision", &expected))
        return invalid (r, "expectedRevision");
      if (expected < 0 || (guint64) expected != r->doc->revision)
        return fail (r, "STALE_REVISION", "Document revision has changed", "expectedRevision");
    }
  return TRUE;
}

static gboolean
save_document (Request *r)
{
  Document    *doc = r->doc;
  gboolean     save_as = json_object_has_member (r->args, "destPath");
  const gchar *path = optional_string (r->args, "destPath", doc->path);
  GError      *error = NULL;
  gboolean     compact = FALSE;

  if (json_object_has_member (r->args, "compact") &&
      ! get_bool (r->args, "compact", &compact))
    return invalid (r, "compact");

  if (! save_as && doc->protected_open)
    return fail (r, "PROTECTED_DOCUMENT", "Save the converted project to a new file", "destPath");
  if (! save_as && doc->imported)
    return fail (r, "IMPORTED_DOCUMENT", "Choose an XCF destination for this import", "destPath");
  if (! path || ! *path)
    return invalid (r, "destPath");
  if (! check_save_revision (r))
    return FALSE;
  if (! gimp_next_save_xcf (doc->image, path, doc->protected_open, &error))
    return native_error (r, error, "destPath");
  doc->metadata_dirty = FALSE;
  if (save_as)
    {
      g_free (doc->path);
      g_free (doc->name);
      doc->path = g_strdup (path);
      doc->name = g_path_get_basename (path);
      doc->imported = FALSE;
      doc->protected_open = FALSE;
    }
  json_object_set_string_member (r->data, "destPath", doc->path);
  save_ack (r, compact);
  return TRUE;
}

static gboolean
save_copy (Request *r)
{
  const gchar *path = get_string (r->args, "destPath");
  GError      *error = NULL;
  gboolean     compact = FALSE;

  if (json_object_has_member (r->args, "compact") &&
      ! get_bool (r->args, "compact", &compact))
    return invalid (r, "compact");

  if (! path || ! *path)
    return invalid (r, "destPath");
  if (! check_save_revision (r))
    return FALSE;
  if (! gimp_next_save_xcf_copy (r->worker->session, r->doc->image, path, &error))
    return native_error (r, error, "destPath");

  json_object_set_string_member (r->data, "destPath", path);
  save_ack (r, compact);
  return TRUE;
}

static gboolean
parse_output (Request        *r,
              JsonObject     *args,
              const gchar    *default_format,
              GimpNextOutput *out)
{
  const gchar *path = get_string (args, "destPath");
  const gchar *format = optional_string (args, "format", default_format);
  const gchar *matte = optional_string (args, "matteHex", "#ffffff");
  gint64       quality = 90, depth = 8;

  if (! path || ! g_path_is_absolute (path))
    return invalid (r, "destPath");
  if (! format || (! str_eq (format, "png") && ! str_eq (format, "jpeg") &&
                   ! str_eq (format, "webp") && ! str_eq (format, "tiff") &&
                   ! str_eq (format, "hdr")))
    return invalid (r, "format");
  {
    const gchar *ext_fmt = gimp_next_raster_format (path);
    if (! ext_fmt || ! str_eq (ext_fmt, format))
      return fail (r, "INVALID_ARGUMENT",
                   "Destination file extension must match export format", "destPath");
  }
  if (json_object_has_member (args, "quality") &&
      (! get_int (args, "quality", &quality) || quality < 1 || quality > 100))
    return invalid (r, "quality");
  if (! valid_hex (matte))
    return invalid (r, "matteHex");
  if (json_object_has_member (args, "bitDepth") &&
      (! get_int (args, "bitDepth", &depth) ||
       (depth != 8 && depth != 16 && depth != 32) ||
       (depth == 16 && ! str_eq (format, "png") && ! str_eq (format, "tiff")) ||
       (depth == 32 && ! str_eq (format, "tiff") && ! str_eq (format, "hdr"))))
    return invalid (r, "bitDepth");
  {
    gboolean strip_meta = FALSE;
    if (json_object_has_member (args, "stripMetadata") &&
        ! get_bool (args, "stripMetadata", &strip_meta))
      return invalid (r, "stripMetadata");
    out->include_metadata = ! strip_meta;
  }
  out->dest_path = path;
  out->format = format;
  out->matte_hex = matte;
  out->quality = quality;
  /* Radiance always needs float input, including when a batch or recipe
   * resamples before the writer sees the pixels. */
  out->bit_depth = str_eq (format, "hdr") ? 32 : depth;
  return TRUE;
}

static void
output_result (JsonObject     *object,
               GimpNextOutput *out)
{
  json_object_set_string_member (object, "destPath", out->dest_path);
  json_object_set_string_member (object, "format", out->format);
  json_object_set_int_member (object, "width", out->width);
  json_object_set_int_member (object, "height", out->height);
  json_object_set_int_member (object, "bytes", out->bytes);
}

static gboolean export_png8 (Request *r, gboolean estimate);

static gboolean
export_estimate_size (Request *r)
{
  GimpImage      *image = r->doc->image;
  const gchar    *format = optional_string (r->args, "format", "jpeg");
  const gchar    *matte = optional_string (r->args, "matteHex", "#ffffff");
  gint64          quality = 90, depth = 8;
  goffset         bytes = 0;
  GError         *error = NULL;
  gboolean        ok;

  if (str_eq (format, "png8"))
    return export_png8 (r, TRUE);
  if (! format || (! str_eq (format, "png") && ! str_eq (format, "jpeg") &&
                   ! str_eq (format, "webp") && ! str_eq (format, "tiff") &&
                   ! str_eq (format, "hdr")))
    return invalid (r, "format");
  if (json_object_has_member (r->args, "quality") &&
      (! get_int (r->args, "quality", &quality) || quality < 1 || quality > 100))
    return invalid (r, "quality");
  if (! valid_hex (matte))
    return invalid (r, "matteHex");
  if (json_object_has_member (r->args, "bitDepth") &&
      (! get_int (r->args, "bitDepth", &depth) ||
       (depth != 8 && depth != 16 && depth != 32) ||
       (depth == 16 && ! str_eq (format, "png") && ! str_eq (format, "tiff")) ||
       (depth == 32 && ! str_eq (format, "tiff") && ! str_eq (format, "hdr"))))
    return invalid (r, "bitDepth");

  ok = gimp_next_estimate_export_size (image, format, (gint) quality, matte, (gint) depth,
                                       &bytes, &error);
  if (! ok)
    return native_error (r, error, "format");

  json_object_set_string_member (r->data, "format", format);
  json_object_set_int_member (r->data, "width", gimp_image_get_width (image));
  json_object_set_int_member (r->data, "height", gimp_image_get_height (image));
  json_object_set_int_member (r->data, "bytes", bytes);
  return TRUE;
}

static void
merge_metadata_tags (GExiv2Metadata *src,
                     GExiv2Metadata *dst,
                     gboolean        is_exif)
{
  g_auto (GStrv) tags = is_exif ? gexiv2_metadata_get_exif_tags (src)
                                : gexiv2_metadata_get_xmp_tags (src);

  if (! tags)
    return;
  for (gint i = 0; tags[i] != NULL; i++)
    {
      g_autoptr (GError) err = NULL;
      g_auto (GStrv) values = NULL;

      if (i > 0 && g_strcmp0 (tags[i], tags[i - 1]) == 0)
        continue;
#if GEXIV2_CHECK_VERSION (0, 16, 0)
      values = gexiv2_metadata_get_tag_multiple (src, tags[i], &err);
#else
      values = gexiv2_metadata_try_get_tag_multiple (src, tags[i], &err);
#endif
      if (err)
        {
          g_clear_error (&err);
          continue;
        }
      if (values)
        {
#if GEXIV2_CHECK_VERSION (0, 16, 0)
          gexiv2_metadata_set_tag_multiple (dst, tags[i], (const gchar **) values, &err);
#else
          gexiv2_metadata_try_set_tag_multiple (dst, tags[i], (const gchar **) values, &err);
#endif
          g_clear_error (&err);
        }
      else
        {
#if GEXIV2_CHECK_VERSION (0, 16, 0)
          g_autofree gchar *val = gexiv2_metadata_get_tag_string (src, tags[i], &err);
#else
          g_autofree gchar *val = gexiv2_metadata_try_get_tag_string (src, tags[i], &err);
#endif
          if (val)
            {
#if GEXIV2_CHECK_VERSION (0, 16, 0)
              gexiv2_metadata_set_tag_string (dst, tags[i], val, &err);
#else
              gexiv2_metadata_try_set_tag_string (dst, tags[i], val, &err);
#endif
              g_clear_error (&err);
            }
        }
    }
}

static gboolean
finalize_import_document (Request *r)
{
  Document    *doc = r->doc;
  GimpImage   *image = doc->image;
  gboolean     has_source = json_object_has_member (r->args, "sourcePath");
  const gchar *source_path = has_source ? get_string (r->args, "sourcePath") : NULL;

  if (has_source && ! source_path)
    return invalid (r, "sourcePath");

  if (json_object_has_member (r->args, "exifPath") ||
      json_object_has_member (r->args, "xmpPath"))
    {
      const gchar            *keys[] = { "exifPath", "xmpPath" };
      g_autoptr (GimpMetadata) metadata = NULL;

      if (! gexiv2_initialize ())
        return fail (r, "FAILED", "Metadata subsystem unavailable", "exifPath");
      metadata = gimp_metadata_new ();
      if (! metadata)
        return fail (r, "FAILED", "Could not allocate metadata container", "exifPath");

      for (guint i = 0; i < G_N_ELEMENTS (keys); i++)
        {
          const gchar             *path;
          g_autofree gchar        *bytes = NULL;
          g_autoptr (GError)       error = NULL;
          g_autoptr (GimpMetadata) part = NULL;
          const guchar            *payload;
          gsize                    payload_len;
          GStatBuf                 st;
          gsize                    len;
          gboolean                 loaded;

          if (! json_object_has_member (r->args, keys[i]))
            continue;
          path = get_string (r->args, keys[i]);
          if (! path || ! g_path_is_absolute (path) ||
              g_stat (path, &st) != 0 || ! S_ISREG (st.st_mode) ||
              st.st_size <= 0 || st.st_size > MAX_BINARY)
            return invalid (r, keys[i]);
          if (! g_file_get_contents (path, &bytes, &len, &error))
            return fail (r, "FAILED", error->message, keys[i]);
          if (! len || len > MAX_BINARY)
            return invalid (r, keys[i]);

          payload = (const guchar *) bytes;
          payload_len = len;
          if (i == 0 && payload_len > 6 && memcmp (payload, "Exif\0\0", 6) == 0)
            {
              payload += 6;
              payload_len -= 6;
            }
          /* Construct an unopened GimpMetadata (avoiding gimp_metadata_new's
           * preloaded preview_manager, which double-frees inside libgexiv2
           * 0.16 when open_buf fails on malformed EXIF/XMP packets). */
          part = g_object_new (GIMP_TYPE_METADATA, NULL);
          loaded = gexiv2_metadata_open_buf (GEXIV2_METADATA (part),
                                             payload, payload_len, &error) &&
                   (i == 0 ? gexiv2_metadata_has_exif (GEXIV2_METADATA (part))
                           : gexiv2_metadata_has_xmp (GEXIV2_METADATA (part)));
          if (! loaded)
            return fail (r, "FAILED", error ? error->message : "Invalid Photoshop metadata", keys[i]);
          merge_metadata_tags (GEXIV2_METADATA (part), GEXIV2_METADATA (metadata), i == 0);
        }
      gimp_image_set_metadata (image, metadata, FALSE);
    }
  if (source_path && *source_path)
    {
      g_autoptr (GFile) src = g_file_new_for_path (source_path);
      gimp_image_set_imported_file (image, src);
      doc->imported = TRUE;
    }
  else if (has_source)
    {
      /* A detached result has no durable source. Protect it until the first save. */
      gimp_image_set_imported_file (image, NULL);
      doc->imported = FALSE;
    }
  gimp_image_undo_free (image);
  gimp_image_clean_all (image);
  doc->metadata_dirty = has_source && ! *source_path;
  snapshot (r);
  return TRUE;
}

static gboolean
internal_staging_path (const gchar *path)
{
  g_auto (GStrv) parts = g_strsplit_set (path, "/\\", -1);

  for (guint i = 0; parts[i] && parts[i + 1]; i++)
    {
      const gchar *dir = parts[i];

      if (! g_ascii_strcasecmp (dir, "recovery") ||
          ! g_ascii_strcasecmp (dir, "photo-merge-tmp") ||
          ! g_ascii_strcasecmp (dir, "external-imports") ||
          ! g_ascii_strcasecmp (dir, "vision-work") ||
          ! g_ascii_strcasecmp (dir, "gen-expand-tmp") ||
          ! g_ascii_strcasecmp (dir, "clipboard") ||
          ! g_ascii_strcasecmp (dir, "window-captures"))
        return TRUE;
    }
  return FALSE;
}

static gboolean
export_image (Request *r)
{
  GimpImage      *image = r->doc->image;
  GimpNextOutput  out = { 0 };
  gboolean        allow_overwrite_source = FALSE;
  gdouble         x, y;
  GError         *error = NULL;

  if (str_eq (get_string (r->args, "format"), "png8"))
    return export_png8 (r, FALSE);
  if (! parse_output (r, r->args, NULL, &out))
    return FALSE;
  if (json_object_has_member (r->args, "allowOverwriteSource") &&
      ! get_bool (r->args, "allowOverwriteSource", &allow_overwrite_source))
    return invalid (r, "allowOverwriteSource");
  if (allow_overwrite_source && internal_staging_path (out.dest_path))
    return fail (r, "INVALID_ARGUMENT", "Cannot overwrite an internal staging file", "destPath");
  if (! gimp_next_export_image_ex (image, out.dest_path, out.format, out.quality, out.matte_hex,
                                   out.bit_depth, allow_overwrite_source, out.include_metadata,
                                   &out.bytes, &error))
    return native_error (r, error, "destPath");

  gimp_image_get_resolution (image, &x, &y);
  out.width = gimp_image_get_width (image);
  out.height = gimp_image_get_height (image);
  output_result (r->data, &out);
  json_object_set_double_member (r->data, "resolutionX", x);
  json_object_set_double_member (r->data, "resolutionY", y);
  json_object_set_boolean_member (r->data, "hasAlpha",
                                  ! str_eq (out.format, "jpeg") && ! str_eq (out.format, "hdr"));
  return TRUE;
}

static gboolean
batch_resize_export (Request *r)
{
  GimpNextSession *session = r->worker->session;
  const gchar     *input = get_string (r->args, "inputPath");
  gint64           max_edge = 1600;
  gboolean         dry_run = FALSE;
  GimpNextOutput   out = { 0 };
  GError          *error = NULL;
  GimpImage       *image;
  JsonArray       *warnings;
  gint             before;
  guint            i;
  gboolean         ok = FALSE;
  const gchar     *target = "inputPath";

  if (! input || ! g_path_is_absolute (input))
    return invalid (r, "inputPath");
  if (! parse_output (r, r->args, "jpeg", &out))
    return FALSE;
  if (json_object_has_member (r->args, "maxLongEdge") &&
      (! get_int (r->args, "maxLongEdge", &max_edge) || max_edge < 16 || max_edge > 16384))
    return invalid (r, "maxLongEdge");
  if (json_object_has_member (r->args, "dryRun") && ! get_bool (r->args, "dryRun", &dry_run))
    return invalid (r, "dryRun");
  if (! gimp_next_check_batch_dest (session, input, out.dest_path, &error))
    return native_error (r, error, "destPath");

  /* Never register this image or consume a document incarnation. The
   * session warning buffer is shared, so drain it even on a load error.
   */
  before = gimp_next_session_get_image_count (session);
  gimp_next_session_clear_warnings (session);
  image = gimp_next_open_batch_input (session, input, &error);
  warnings = json_array_new ();
  for (i = 0; i < gimp_next_session_get_warning_count (session); i++)
    json_array_add_string_element (warnings, gimp_next_session_get_warning (session, i));
  json_object_set_array_member (r->data, "warnings", warnings);
  gimp_next_session_clear_warnings (session);

  if (image)
    {
      const gchar *precision = NULL;

      gimp_enum_get_value (GIMP_TYPE_PRECISION, gimp_image_get_precision (image),
                           NULL, &precision, NULL, NULL);
      json_object_set_string_member (r->data, "sourcePrecision", precision);
      json_object_set_object_member (r->data, "sourceProfile", snapshot_color_profile (image));
      json_object_set_boolean_member (r->data, "hadAlpha", gimp_image_has_alpha (image));
      json_object_set_int_member (r->data, "origWidth", gimp_image_get_width (image));
      json_object_set_int_member (r->data, "origHeight", gimp_image_get_height (image));
      target = "destPath";
      /* Batch images bypass register_document(). XCF stores clipping flags,
       * but the derived filters have to be rebuilt before rendering. */
      if (! dry_run)
        sync_clipping_masks (image);
      ok = gimp_next_resize_export (image, max_edge, dry_run, &out, &error);
      g_object_unref (image);
      gimp_next_session_clear_warnings (session);
    }

  if (gimp_next_session_get_image_count (session) != before)
    {
      g_clear_error (&error);
      return fail (r, "FAILED", "Batch changed the session image count", "session");
    }
  if (! ok)
    return native_error (r, error, target);

  json_object_set_string_member (r->data, "inputPath", input);
  json_object_set_string_member (r->data, "destPath", out.dest_path);
  json_object_set_boolean_member (r->data, "dryRun", dry_run);
  json_object_set_string_member (r->data, "format", out.format);
  json_object_set_int_member (r->data, "outWidth", out.width);
  json_object_set_int_member (r->data, "outHeight", out.height);
  json_object_set_boolean_member (r->data, "resized", out.scale < 1.0);
  json_object_set_boolean_member (r->data, "upscaled", FALSE);
  json_object_set_boolean_member (r->data, "matteApplied", str_eq (out.format, "jpeg"));
  if (! dry_run)
    json_object_set_int_member (r->data, "bytes", out.bytes);
  return TRUE;
}

static gboolean
recipe_bounds (Request       *r,
               GimpLayer     *layer,
               GeglRectangle *rect)
{
  GimpImage   *image = r->doc->image;
  JsonNode    *node = json_object_get_member (r->args, "bounds");
  JsonObject  *bounds;
  const gchar *mode;
  gint64       width, height;

  *rect = *GEGL_RECTANGLE (0, 0, gimp_image_get_width (image), gimp_image_get_height (image));
  if (! node)
    return TRUE;
  if (! JSON_NODE_HOLDS_OBJECT (node))
    return invalid (r, "bounds");
  bounds = json_node_get_object (node);
  mode = optional_string (bounds, "mode", "document");
  if (g_strcmp0 (mode, "document") == 0)
    return TRUE;
  if (layer && g_strcmp0 (mode, "layer") == 0)
    {
      gimp_item_get_offset (GIMP_ITEM (layer), &rect->x, &rect->y);
      rect->width = gimp_item_get_width (GIMP_ITEM (layer));
      rect->height = gimp_item_get_height (GIMP_ITEM (layer));
      return TRUE;
    }
  if (g_strcmp0 (mode, "fixed") != 0 ||
      ! json_object_has_member (bounds, "x") || ! optional_offset (bounds, "x", &rect->x) ||
      ! json_object_has_member (bounds, "y") || ! optional_offset (bounds, "y", &rect->y) ||
      ! get_int (bounds, "width", &width) || width < 1 || width > GIMP_MAX_IMAGE_SIZE ||
      ! get_int (bounds, "height", &height) || height < 1 || height > GIMP_MAX_IMAGE_SIZE)
    return invalid (r, "bounds");
  rect->width = width;
  rect->height = height;
  return TRUE;
}

static gboolean
export_recipe (Request *r)
{
  GimpImage       *image = r->doc->image;
  JsonNode        *node = json_object_get_member (r->args, "source");
  JsonObject      *source;
  const gchar     *kind;
  const gchar     *sampling = optional_string (r->args, "sampling", "cubic");
  GimpLayer       *layer = NULL;
  GeglRectangle    bounds;
  GeglSamplerType  sampler;
  gboolean         trim = FALSE;
  JsonArray       *entries, *results;
  GimpNextOutput   outputs[16] = { { 0 } };
  guint            i, count;
  GError          *error = NULL;

  if (! node || ! JSON_NODE_HOLDS_OBJECT (node))
    return invalid (r, "source");
  source = json_node_get_object (node);
  kind = get_string (source, "kind");
  if (g_strcmp0 (kind, "group") == 0 || g_strcmp0 (kind, "layer") == 0)
    {
      const gchar *id = get_string (source, "layerId");

      if (! id || ! *id)
        return invalid (r, "layerId");
      layer = find_layer (image, id);
      if (! layer)
        return fail (r, "MISSING_TARGET", "Recipe target no longer exists", "layerId");
      if (GIMP_IS_GROUP_LAYER (layer) != str_eq (kind, "group"))
        return fail (r, "INVALID_TARGET", "Recipe target has a different kind", "layerId");
    }
  else if (g_strcmp0 (kind, "document") != 0)
    return invalid (r, "source");
  if (! recipe_bounds (r, layer, &bounds))
    return FALSE;
  if (g_strcmp0 (sampling, "nearest") == 0)
    sampler = GEGL_SAMPLER_NEAREST;
  else if (g_strcmp0 (sampling, "linear") == 0)
    sampler = GEGL_SAMPLER_LINEAR;
  else if (g_strcmp0 (sampling, "cubic") == 0)
    sampler = GEGL_SAMPLER_CUBIC;
  else
    return invalid (r, "sampling");
  if (json_object_has_member (r->args, "trim") && ! get_bool (r->args, "trim", &trim))
    return invalid (r, "trim");

  node = json_object_get_member (r->args, "outputs");
  if (! node || ! JSON_NODE_HOLDS_ARRAY (node))
    return invalid (r, "outputs");
  entries = json_node_get_array (node);
  count = json_array_get_length (entries);
  if (! count || count > G_N_ELEMENTS (outputs))
    return invalid (r, "outputs");
  {
    gboolean strip_all_meta = FALSE;
    if (json_object_has_member (r->args, "stripMetadata") &&
        ! get_bool (r->args, "stripMetadata", &strip_all_meta))
      return invalid (r, "stripMetadata");
    for (i = 0; i < count; i++)
      {
        node = json_array_get_element (entries, i);
        if (! JSON_NODE_HOLDS_OBJECT (node))
          return invalid (r, "outputs");
        if (! parse_output (r, json_node_get_object (node), "png", &outputs[i]))
          return FALSE;
        if (strip_all_meta)
          outputs[i].include_metadata = FALSE;
        if (! get_number (json_node_get_object (node), "scale", &outputs[i].scale) ||
            outputs[i].scale < 0.05 || outputs[i].scale > 16)
          return invalid (r, "scale");
      }
  }
  if (! gimp_next_export_recipe (image, layer, &bounds, trim, sampler, outputs, count, &error))
    return native_error (r, error, "destPath");

  results = json_array_new ();
  for (i = 0; i < count; i++)
    {
      JsonObject *entry = json_object_new ();

      output_result (entry, &outputs[i]);
      json_object_set_double_member (entry, "scale", outputs[i].scale);
      json_array_add_object_element (results, entry);
    }
  json_object_set_int_member (r->data, "revision", r->doc->revision);
  json_object_set_array_member (r->data, "outputs", results);
  return TRUE;
}

static gboolean
capture_patch (Request *r)
{
  Document         *doc = r->doc;
  GimpImage        *image = doc->image;
  GimpChannel      *selection = gimp_image_get_mask (image);
  GimpLayer        *layer = NULL;
  const gchar      *scope = optional_string (r->args, "scope", "merged");
  const gchar      *crop_path = get_string (r->args, "cropPath");
  const gchar      *mask_path = get_string (r->args, "maskPath");
  const gchar      *precision = NULL;
  gint64            padding = 32;
  GeglRectangle     selected, bounds;
  JsonObject       *rect;
  gboolean          converted;
  g_autofree gchar *digest = NULL;
  GError           *error = NULL;

  if (! crop_path || ! g_path_is_absolute (crop_path))
    return invalid (r, "cropPath");
  if (! mask_path || ! g_path_is_absolute (mask_path))
    return invalid (r, "maskPath");
  if (json_object_has_member (r->args, "padding") &&
      (! get_int (r->args, "padding", &padding) || padding < 0 || padding > 256))
    return invalid (r, "padding");
  if (g_strcmp0 (scope, "layer") == 0)
    {
      if (! get_string (r->args, "layerId"))
        return invalid (r, "layerId");
      layer = lookup_layer (r, "layerId");
      if (! layer)
        return FALSE;
    }
  else if (g_strcmp0 (scope, "merged") != 0)
    return invalid (r, "scope");

  if (gimp_channel_is_empty (selection) ||
      ! gimp_item_bounds (GIMP_ITEM (selection), &selected.x, &selected.y,
                          &selected.width, &selected.height))
    return fail (r, "INVALID_ARGUMENT", "Make a selection before capturing a repair region",
                 "selection");
  bounds.x = MAX (0, selected.x - padding);
  bounds.y = MAX (0, selected.y - padding);
  bounds.width = MIN (gimp_image_get_width (image), selected.x + selected.width + padding) - bounds.x;
  bounds.height = MIN (gimp_image_get_height (image), selected.y + selected.height + padding) - bounds.y;
  digest = gimp_next_capture_patch (image, layer, &bounds, crop_path, mask_path, &error);
  if (! digest)
    return native_error (r, error, "cropPath");

  gimp_enum_get_value (GIMP_TYPE_PRECISION, gimp_image_get_precision (image),
                       NULL, &precision, NULL, NULL);
  converted = gimp_image_get_precision (image) != GIMP_PRECISION_U8_NON_LINEAR;
  if (! converted)
    {
      GimpColorProfile            *profile = gimp_image_get_color_profile (image);
      g_autoptr (GimpColorProfile) srgb = gimp_color_profile_new_rgb_srgb ();

      if (! profile)
        profile = gimp_image_get_builtin_color_profile (image);
      converted = ! gimp_color_profile_is_equal (profile, srgb);
    }
  json_object_set_int_member (r->data, "revision", doc->revision);
  json_object_set_int_member (r->data, "incarnation", doc->incarnation);
  json_object_set_string_member (r->data, "scope", scope);
  if (layer)
    set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  else
    json_object_set_null_member (r->data, "layerId");
  rect = json_object_new ();
  set_rect (rect, bounds.x, bounds.y, bounds.width, bounds.height);
  json_object_set_object_member (r->data, "bounds", rect);
  rect = json_object_new ();
  set_rect (rect, selected.x, selected.y, selected.width, selected.height);
  json_object_set_object_member (r->data, "selectionBounds", rect);
  json_object_set_string_member (r->data, "cropPath", crop_path);
  json_object_set_string_member (r->data, "maskPath", mask_path);
  json_object_set_string_member (r->data, "patchSha256", digest);
  json_object_set_string_member (r->data, "sourcePrecision", precision);
  json_object_set_boolean_member (r->data, "convertedTo8BitSrgb", converted);
  return TRUE;
}

static gboolean
insert_candidate (Request *r)
{
  JsonObject    *args = r->args;
  const gchar   *candidate_path = get_string (args, "candidatePath");
  const gchar   *mask_path = get_string (args, "maskPath");
  const gchar   *name = optional_string (args, "name", "Repair Candidate");
  const gchar   *source_id = get_string (args, "sourceLayerId");
  GimpLayer     *source = NULL;
  GimpLayer     *layer;
  gint64         x, y, width, height, expected;
  GeglRectangle  bounds;
  gboolean       allow_stale = FALSE;
  GError        *error = NULL;
  g_autoptr (GeglBuffer) candidate = NULL;
  g_autoptr (GeglBuffer) mask = NULL;

  if (! candidate_path || ! g_path_is_absolute (candidate_path))
    return invalid (r, "candidatePath");
  if (! mask_path || ! g_path_is_absolute (mask_path))
    return invalid (r, "maskPath");
  if (! get_int (args, "x", &x) || x < -32768 || x > 32768)
    return invalid (r, "x");
  if (! get_int (args, "y", &y) || y < -32768 || y > 32768)
    return invalid (r, "y");
  if (! get_int (args, "width", &width) || width < 1 || width > GIMP_MAX_IMAGE_SIZE)
    return invalid (r, "width");
  if (! get_int (args, "height", &height) || height < 1 || height > GIMP_MAX_IMAGE_SIZE)
    return invalid (r, "height");
  if (! valid_name (name))
    return invalid (r, "name");
  if (json_object_has_member (args, "sourceLayerId"))
    {
      if (! parse_id (source_id, "layer-"))
        return invalid (r, "sourceLayerId");
      source = find_layer (r->doc->image, source_id);
    }
  if (json_object_has_member (args, "allowStalePlacement") &&
      ! get_bool (args, "allowStalePlacement", &allow_stale))
    return invalid (r, "allowStalePlacement");
  if (json_object_has_member (args, "expectedRevision"))
    {
      if (! get_int (args, "expectedRevision", &expected))
        return invalid (r, "expectedRevision");
      if (! allow_stale && (expected < 0 || (guint64) expected != r->doc->revision))
        return fail (r, "STALE_ALIGNMENT",
                     "Document changed since repair job started; "
                     "review alignment before placing candidate on a new layer",
                     "expectedRevision");
    }

  bounds = *GEGL_RECTANGLE (x, y, width, height);
  candidate = gimp_next_load_patch_png (candidate_path, &bounds, &error);
  if (! candidate)
    return native_error (r, error, "candidatePath");
  mask = gimp_next_load_patch_png (mask_path, &bounds, &error);
  if (! mask)
    return native_error (r, error, "maskPath");
  layer = gimp_next_insert_candidate (r->doc->image, source, &bounds, name,
                                      candidate, mask, &error);
  if (! layer)
    return native_error (r, error, "layerId");
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  set_id (r->data, "maskId", "mask", gimp_item_get_id (GIMP_ITEM (gimp_layer_get_mask (layer))));
  json_object_set_boolean_member (r->data, "placedAboveDeletedSource", source_id && ! source);
  r->doc->revision++;
  return TRUE;
}

gboolean
layer_destination (Request    *r,
                   GimpLayer  *moving,
                   GimpLayer **parent,
                   gint       *position)
{
  JsonNode      *node = json_object_get_member (r->args, "parentId");
  GimpContainer *layers = gimp_image_get_layers (r->doc->image);
  gint64         index = 0;
  gint           count;

  *parent = NULL;
  if (node && ! JSON_NODE_HOLDS_NULL (node))
    {
      if (! get_string (r->args, "parentId"))
        return invalid (r, "parentId");
      *parent = lookup_layer (r, "parentId");
      if (! *parent)
        return FALSE;
      if (! GIMP_IS_GROUP_LAYER (*parent))
        return fail (r, "INVALID_TARGET", "Parent must be a layer group", "parentId");
      if (moving && (moving == *parent ||
                     gimp_viewable_is_ancestor (GIMP_VIEWABLE (moving), GIMP_VIEWABLE (*parent))))
        return invalid (r, "parentId");
      layers = gimp_viewable_get_children (GIMP_VIEWABLE (*parent));
    }

  if ((moving || json_object_has_member (r->args, "position")) &&
      (! get_int (r->args, "position", &index) || index < 0))
    return invalid (r, "position");

  /* The final index excludes the item being moved within the same stack. */
  count = gimp_container_get_n_children (layers);
  if (moving && gimp_layer_get_parent (moving) == *parent)
    count--;
  *position = MIN (index, count);
  return TRUE;
}

static void remap_duplicated_subtree_uids (GimpItem *root);

static gboolean
add_layer (Request   *r,
           GimpLayer *original)
{
  GimpImage *image = r->doc->image;
  GimpLayer *layer = NULL;

  if (original || str_eq (r->command, "layer.duplicate"))
    {
      GPtrArray *targets = resolve_target_layers (r, original, TRUE);
      gint64     dx = 0, dy = 0;
      gboolean   has_shift = FALSE;
      gboolean   grouped = FALSE;
      JsonArray *created_ids = NULL;
      guint      i;

      if (! targets)
        return FALSE;
      if (json_object_has_member (r->args, "dx"))
        {
          if (! get_int (r->args, "dx", &dx) || dx < -32768 || dx > 32768)
            {
              g_ptr_array_unref (targets);
              return invalid (r, "dx");
            }
          has_shift = has_shift || (dx != 0);
        }
      if (json_object_has_member (r->args, "dy"))
        {
          if (! get_int (r->args, "dy", &dy) || dy < -32768 || dy > 32768)
            {
              g_ptr_array_unref (targets);
              return invalid (r, "dy");
            }
          has_shift = has_shift || (dy != 0);
        }
      grouped = TRUE;
      created_ids = json_array_new ();
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD,
                                   has_shift
                                     ? (targets->len > 1 ? "Duplicate & move layers" : "Duplicate & move layer")
                                     : (targets->len > 1 ? "Duplicate layers" : "Duplicate layer"));
      for (i = 0; i < targets->len; i++)
        {
          GimpLayer *src = g_ptr_array_index (targets, i);
          GimpLayer *dup = gimp_next_duplicate_layer (src);
          g_autofree gchar *dup_id_str = NULL;

          if (! dup)
            {
              if (grouped)
                gimp_image_undo_group_end (image);
              json_array_unref (created_ids);
              g_ptr_array_unref (targets);
              return fail (r, "FAILED", "Cannot duplicate layer", "layerId");
            }
          remap_duplicated_subtree_uids (GIMP_ITEM (dup));
          if (has_shift)
            gimp_item_translate (GIMP_ITEM (dup), (gint) dx, (gint) dy, TRUE);
          dup_id_str = g_strdup_printf ("layer-%d", gimp_item_get_id (GIMP_ITEM (dup)));
          json_array_add_string_element (created_ids, dup_id_str);
          layer = dup;
        }
      if (grouped)
        gimp_image_undo_group_end (image);
      g_ptr_array_unref (targets);
      json_object_set_array_member (r->data, "layerIds", created_ids);
    }
  else
    {
      const gchar *kind = optional_string (r->args, "kind", "layer");
      const gchar *fill = optional_string (r->args, "fill", "transparent");
      gboolean     group = g_strcmp0 (kind, "group") == 0;
      const gchar *name = optional_string (r->args, "name", group ? "Group" : "Layer");
      GimpLayer   *parent;
      gint         position;

      if (! group && g_strcmp0 (kind, "layer") != 0)
        return invalid (r, "kind");
      if (! valid_name (name))
        return invalid (r, "name");
      if (! valid_fill (fill))
        return invalid (r, "fill");
      if (! layer_destination (r, NULL, &parent, &position))
        return FALSE;

      if (group)
        {
          JsonNode *frame = json_object_get_member (r->args,"artboard");
          if (frame && (! JSON_NODE_HOLDS_OBJECT (frame) || parent)) return invalid (r,"artboard");
          layer = gimp_group_layer_new (image);
          gimp_object_set_name (GIMP_OBJECT (layer), name);
          if (frame)
            {
              g_autoptr (JsonObject) board = json_object_new ();
              attach_parasite_json (GIMP_ITEM (layer),NC_BOARD,board,FALSE);
            }
        }
      else
        layer = gimp_next_new_layer (image, name, fill);

      if (layer && ! gimp_image_add_layer (image, layer, parent, position, TRUE))
        g_clear_object (&layer);
    }

  if (! layer)
    return fail (r, "FAILED", "Cannot add layer", "layerId");
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
link_asset (Request   *r,
            GimpLayer *target)
{
  GimpImage        *image = r->doc->image;
  const gchar      *path = get_string (r->args, "path");
  const gchar      *name = get_string (r->args, "name");
  g_autoptr (GFile) file = NULL;
  GError           *error = NULL;
  GimpLink         *link;
  gint              x = 0, y = 0;

  if (target && ! gimp_item_is_link_layer (GIMP_ITEM (target)))
    return fail (r, "INVALID_TARGET", "Expected a linked layer", "layerId");
  if (target && (gimp_item_is_content_locked (GIMP_ITEM (target), NULL) ||
                 gimp_item_is_position_locked (GIMP_ITEM (target), NULL)))
    return fail (r, "TARGET_LOCKED", "Layer content or position is locked", "layerId");
  if (! path || ! g_path_is_absolute (path) || ! gimp_next_raster_format (path))
    return invalid (r, "path");
  if (! g_file_test (path, G_FILE_TEST_IS_REGULAR))
    return fail (r, "FAILED", "Cannot open linked asset", "path");
  if (! target && json_object_has_member (r->args, "name") && ! valid_name (name))
    return invalid (r, "name");
  if (! optional_offset (r->args, "x", &x) || ! optional_offset (r->args, "y", &y))
    return invalid (r, "offset");

  file = g_file_new_for_path (path);
  link = gimp_link_new (image->gimp, file, 0, 0, FALSE, NULL, &error);
  if (! link || error || gimp_link_is_broken (link) || ! gimp_link_is_monitored (link))
    {
      g_clear_object (&link);
      return native_error (r, error, "path");
    }
  if (target)
    {
      GimpLinkLayer         *layer = GIMP_LINK_LAYER (target);
      GimpLayerMask         *mask = gimp_layer_get_mask (target);
      gboolean               broken = gimp_link_is_broken (gimp_link_layer_get_link (layer));
      GimpMatrix3            matrix;
      GimpInterpolationType  interpolation;

      gimp_link_layer_get_transform (layer, &matrix, &x, &y, &interpolation);
      /* Record the source and matrix together, without an additional
       * drawable transform undo for the derived raster.
       */
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Repair link");
      if (mask)
        gimp_image_undo_push_drawable_mod (image, NULL, GIMP_DRAWABLE (mask), TRUE);
      if (broken)
        {
          /* A missing source has no full-size buffer to re-render on
           * undo. Restore its cached XCF pixels after swapping links.
           */
          gimp_image_undo_push_drawable_mod (image, NULL, GIMP_DRAWABLE (layer), TRUE);
          gimp_image_undo_push_item_rename (image, NULL, GIMP_ITEM (layer));
        }
      gimp_image_undo_push_link_layer (image, "Repair link", layer);
      gimp_link_layer_set_link_with_matrix (layer, link, &matrix, interpolation, x, y, FALSE);
      gimp_image_undo_group_end (image);
    }
  else
    {
      target = gimp_link_layer_new (image, link);
      if (target)
        {
          if (name)
            {
              gimp_rasterizable_set_auto_rename (GIMP_RASTERIZABLE (target), FALSE);
              gimp_object_set_name (GIMP_OBJECT (target), name);
            }
          gimp_item_set_offset (GIMP_ITEM (target), x, y);
          if (! gimp_image_add_layer (image, target, NULL, 0, TRUE))
            g_clear_object (&target);
        }
    }
  g_object_unref (link);
  if (! target)
    return fail (r, "FAILED", "Cannot place linked layer", "path");
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (target)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
set_transform (Request   *r,
               GimpLayer *layer)
{
  GimpItem *item = GIMP_ITEM (layer);
  gdouble   sx, sy;
  gboolean  resample = FALSE;
  gint      x, y;
  gint      target_x, target_y;
  gint64    opt_x = 0, opt_y = 0;

  if (! get_number (r->args, "scaleX", &sx) || sx < 0.05 || sx > 10 ||
      ! get_number (r->args, "scaleY", &sy) || sy < 0.05 || sy > 10)
    return invalid (r, "scale");
  if (json_object_has_member (r->args, "allowResample") &&
      ! get_bool (r->args, "allowResample", &resample))
    return invalid (r, "allowResample");
  if (gimp_item_is_content_locked (item, NULL) || gimp_item_is_position_locked (item, NULL))
    return fail (r, "TARGET_LOCKED", "Layer content or position is locked", "layerId");
  gimp_item_get_offset (item, &x, &y);
  target_x = x;
  target_y = y;
  if (json_object_has_member (r->args, "offsetX"))
    {
      if (! get_int (r->args, "offsetX", &opt_x) || opt_x < -32768 || opt_x > 32768)
        return invalid (r, "offsetX");
      target_x = (gint) opt_x;
    }
  if (json_object_has_member (r->args, "offsetY"))
    {
      if (! get_int (r->args, "offsetY", &opt_y) || opt_y < -32768 || opt_y > 32768)
        return invalid (r, "offsetY");
      target_y = (gint) opt_y;
    }
  if (gimp_item_is_link_layer (item))
    {
      GimpLinkLayer *linked = GIMP_LINK_LAYER (layer);
      GimpLink      *link = gimp_link_layer_get_link (linked);
      GimpLayerMask *mask = gimp_layer_get_mask (layer);
      GimpMatrix3    matrix, previous;
      gdouble        scale[2] = { sx, sy };
      gint           origin[2], size[2], target[2] = { target_x, target_y };

      if (gimp_link_is_broken (link))
        return fail (r, "INVALID_TARGET", "Repair the link before scaling", "layerId");
      gimp_link_get_size (link, &size[0], &size[1]);
      gimp_link_layer_get_transform (linked, &previous, &origin[0], &origin[1], NULL);
      if (! gimp_matrix3_is_affine (&previous))
        return fail (r, "INVALID_TARGET", "Cannot scale a perspective link", "layerId");

      /* Set absolute source-axis scales without dropping a previous flip or
       * turn. Pin the transformed bounding box to the requested top left. */
      matrix = previous;
      for (gint i = 0; i < 2; i++)
        {
          gdouble length = hypot (previous.coeff[0][i], previous.coeff[1][i]);

          if (length < 1e-10 || size[i] <= 0)
            return invalid (r, "scale");
          if (fabs (scale[i] - length) <= 1e-7)
            continue;
          matrix.coeff[0][i] = previous.coeff[0][i] / length * scale[i];
          matrix.coeff[1][i] = previous.coeff[1][i] / length * scale[i];
        }
      if (x == target_x && y == target_y && gimp_matrix3_equal (&previous, &matrix))
        return TRUE;
      for (gint i = 0; i < 2; i++)
        {
          gdouble *row = matrix.coeff[i];

          if (fabs (row[0]) * size[0] + fabs (row[1]) * size[1] > GIMP_MAX_IMAGE_SIZE)
            return invalid (r, "scale");
          row[2] = target[i] - row[0] * origin[0] - row[1] * origin[1]
                   - MIN (0.0, row[0] * size[0]) - MIN (0.0, row[1] * size[1]);
        }
      gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_ITEM_SCALE, "Scale linked layer");
      gimp_link_layer_set_transform (linked, &matrix, GIMP_INTERPOLATION_CUBIC, TRUE);
      if (mask)
        {
          gimp_item_get_offset (item, &x, &y);
          gimp_item_scale (GIMP_ITEM (mask), gimp_item_get_width (item),
                           gimp_item_get_height (item), x, y, GIMP_INTERPOLATION_CUBIC, NULL);
        }
      gimp_image_undo_group_end (r->doc->image);
    }
  else
    {
      gint width = MAX (1, (gint) llround (gimp_item_get_width (item) * sx));
      gint height = MAX (1, (gint) llround (gimp_item_get_height (item) * sy));

      if (GIMP_IS_GROUP_LAYER (layer) || has_live_source (layer))
        return fail (r, "INVALID_TARGET", "Expected a raster or linked layer", "layerId");
      if (! resample)
        return fail (r, "RESAMPLE_REQUIRED", "Scaling raster pixels requires allowResample",
                     "allowResample");
      if (width > GIMP_MAX_IMAGE_SIZE || height > GIMP_MAX_IMAGE_SIZE)
        return invalid (r, "scale");
      if (width == gimp_item_get_width (item) && height == gimp_item_get_height (item) &&
          target_x == x && target_y == y)
        return TRUE;
      if (gimp_item_parasite_find (item, SHAPE_PARASITE_NAME))
        {
          GimpMatrix3 change;
          GimpInterpolationType interp = GIMP_INTERPOLATION_CUBIC;

          gimp_matrix3_identity (&change);
          gimp_matrix3_scale (&change, (gdouble) width / gimp_item_get_width (item),
                              (gdouble) height / gimp_item_get_height (item));
          gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_ITEM_SCALE, "Scale shape");
          gimp_item_scale (item, width, height, target_x, target_y, interp, NULL);
          transform_source_placement (item, &change, &interp);
          gimp_image_undo_group_end (r->doc->image);
        }
      else
        gimp_item_scale (item, width, height, target_x, target_y, GIMP_INTERPOLATION_CUBIC, NULL);
    }
  r->doc->revision++;
  return TRUE;
}

/* The group's aggregate lock also counts its children, including the
 * protected preview we are moving. Only actual ancestor locks apply here. */
static gboolean
parent_content_locked (GimpItem *item)
{
  for (GimpItem *p = gimp_item_get_parent (item); p; p = gimp_item_get_parent (p))
    if (gimp_item_get_lock_content (p)) return TRUE;
  return FALSE;
}

/* A Smart Object protects its preview pixels, not its position in the
 * composition. Locks inherited from a parent group still apply. */
static gboolean
layer_structure_locked (GimpLayer *layer)
{
  GimpItem *item = GIMP_ITEM (layer);

  if (gimp_item_parasite_find (item, SMART_META) || gimp_item_parasite_find (item, NC_FILL_META))
    return parent_content_locked (item);
  return gimp_item_is_content_locked (item, NULL);
}

static gboolean ordered_layer_roots (Request *r, guint limit, GPtrArray *roots);
static GArray *source_frames (GimpImage *image);
static void update_source_frames (GimpImage *image, GArray *frames, gint crop_x, gint crop_y,
                                  const GimpInterpolationType *interp, const GimpMatrix3 *transform);
static GeglBuffer *nc_filter_mask_buffer (const guint8 *pixels, guint mw, guint mh, gint w, gint h);

/* Scale-only changes can keep the original samples. Crops, padding and
 * arbitrary turns need a new mask in layer coordinates. Check the existing
 * XCF filter-mask byte limit before editing the image or its history. */
static gboolean
filter_mask_fits (Request *r, GimpItem *item, gint w, gint h)
{
  if ((guint64) w * h > MAX_BINARY - 8 && gimp_item_parasite_find (item, NC_FILTER_MASK))
    return fail (r, "FRAME_TOO_LARGE", "The transformed filter mask would exceed 32 MiB", "layerId");
  return TRUE;
}

static gboolean
filter_transform_fits (Request *r, GimpItem *item, const GimpMatrix3 *matrix)
{
  gint x, y, x1, y1, x2, y2;

  if (! gimp_item_parasite_find (item, NC_FILTER_MASK)) return TRUE;
  gimp_item_get_offset (item, &x, &y);
  gimp_transform_resize_boundary (matrix, GIMP_TRANSFORM_RESIZE_ADJUST, x, y,
                                  x + gimp_item_get_width (item), y + gimp_item_get_height (item),
                                  &x1, &y1, &x2, &y2);
  return filter_mask_fits (r, item, x2 - x1, y2 - y1);
}

#include "gimp_next_everyday.inc"

static void
transform_filter_mask (GimpItem *item, gint old_w, gint old_h, GimpMatrix3 *change,
                       GimpInterpolationType interp)
{
  guint mw, mh;
  const guint8 *src = nc_filter_mask (item, &mw, &mh);
  gint w = gimp_item_get_width (item), h = gimp_item_get_height (item);
  g_autoptr (GeglBuffer) input = NULL;
  g_autoptr (GeglBuffer) output = NULL;
  g_autofree guint8 *data = NULL;
  GeglRectangle rect = { 0, 0, w, h };

  if (! src || ! gimp_item_is_attached (item) ||
      (old_w == w && old_h == h && gimp_matrix3_is_identity (change))) return;
  g_return_if_fail ((guint64) w * h <= MAX_BINARY - 8);

  input = nc_filter_mask_buffer (src, mw, mh, old_w, old_h);
  if (interp == GIMP_INTERPOLATION_NONE)
    {
      rect.x = -change->coeff[0][2];
      rect.y = -change->coeff[1][2];
      output = g_steal_pointer (&input);
    }
  else
    {
      output = gegl_buffer_new (&rect, babl_format ("Y u8"));
      gimp_gegl_apply_transform (input, NULL, NULL, output, interp, change);
    }
  data = g_malloc (8 + (gsize) w * h);
  gegl_buffer_get (output, &rect, 1.0, babl_format ("Y u8"), data + 8, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
  store_filter_mask (item, w, h, data);
}

static gboolean
change_layer (Request   *r,
              GimpLayer *layer)
{
  GimpItem *target = layer ? GIMP_ITEM (layer) : NULL;
  gboolean  value;

  if (str_eq (r->command, "layer.duplicate"))
    return add_layer (r, layer);
  if (str_eq (r->command, "layer.delete"))
    {
      GPtrArray *targets = resolve_target_layers (r, layer, TRUE);
      guint      i;

      if (! targets)
        return FALSE;
      for (i = 0; i < targets->len; i++)
        {
          GimpLayer *l = g_ptr_array_index (targets, i);
          if (layer_structure_locked (l))
            {
              g_ptr_array_unref (targets);
              return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
            }
        }
      if (targets->len > 1)
        gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_IMAGE_ITEM_REMOVE, "Delete layers");
      for (i = 0; i < targets->len; i++)
        {
          GimpLayer *l = g_ptr_array_index (targets, i);
          if (gimp_item_is_attached (GIMP_ITEM (l)))
            gimp_image_remove_layer (r->doc->image, l, TRUE, NULL);
        }
      if (targets->len > 1)
        gimp_image_undo_group_end (r->doc->image);
      g_ptr_array_unref (targets);
    }
  else if (str_eq (r->command, "layer.addAlpha"))
    {
      if (GIMP_IS_GROUP_LAYER (layer))
        return fail (r, "INVALID_TARGET", "Cannot add alpha to a layer group", "layerId");
      if (gimp_item_is_content_locked (target, NULL))
        return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
      if (gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
        return TRUE;
      gimp_layer_add_alpha (layer);
    }
  else if (str_eq (r->command, "layer.resizeToImage"))
    {
      GimpImage *image = r->doc->image;
      gint       x, y;
      gint       width = gimp_item_get_width (target);
      gint       height = gimp_item_get_height (target);
      gint64     new_width = gimp_image_get_width (image);
      gint64     new_height = gimp_image_get_height (image);
      gboolean   preserve = FALSE;
      gboolean   source = gimp_item_parasite_find (target, SHAPE_PARASITE_NAME) ||
                          gimp_item_parasite_find (target, NC_FILTER_MASK);

      if (json_object_has_member (r->args, "preserveOutside") &&
          ! get_bool (r->args, "preserveOutside", &preserve))
        return invalid (r, "preserveOutside");

      if (GIMP_IS_GROUP_LAYER (layer) || has_live_source (layer))
        return fail (r, "INVALID_TARGET", "Expand to canvas requires a raster layer", "layerId");
      if (gimp_item_is_content_locked (target, NULL))
        return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
      if (gimp_item_is_position_locked (target, NULL))
        return fail (r, "TARGET_LOCKED", "Layer position is locked", "layerId");
      gimp_item_get_offset (target, &x, &y);
      if (preserve)
        {
          /* A brush stroke can require more space but should never crop the
           * layer. Resize to the union, retaining the original pixel origin. */
          new_width = MAX (new_width, (gint64) x + width) - MIN (0, x);
          new_height = MAX (new_height, (gint64) y + height) - MIN (0, y);
          if (new_width > GIMP_MAX_IMAGE_SIZE || new_height > GIMP_MAX_IMAGE_SIZE)
            return fail (r, "INVALID_TARGET", "Expanded layer exceeds the size limit", "layerId");
          x = MAX (0, x);
          y = MAX (0, y);
        }
      if (! x && ! y && width == new_width && height == new_height)
        return TRUE;
      if (! filter_mask_fits (r, target, new_width, new_height)) return FALSE;
      if (preserve || source)
        gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_ITEM_RESIZE,
                                     preserve ? "Expand layer for painting" : "Layer to image size");
      if (preserve)
        {
          /* Without alpha GIMP substitutes the background color for transparent fill. */
          if (! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
            gimp_layer_add_alpha (layer);
          gimp_item_resize (target, gimp_get_user_context (image->gimp), GIMP_FILL_TRANSPARENT,
                            new_width, new_height, x, y);
        }
      else
        gimp_layer_resize_to_image (layer, gimp_get_user_context (image->gimp), GIMP_FILL_TRANSPARENT);
      if (source)
        {
          GimpMatrix3 change;
          gimp_matrix3_identity (&change);
          gimp_matrix3_translate (&change, x, y);
          transform_source_placement (target, &change, NULL);
          transform_filter_mask (target, width, height, &change, GIMP_INTERPOLATION_NONE);
        }
      if (preserve || source) gimp_image_undo_group_end (image);
    }
  else if (str_eq (r->command, "layer.rotate"))
    {
      gdouble     angle_deg = 0.0;
      gdouble     rad;
      gint        ox, oy, lw, lh;
      gdouble     cx, cy;
      GimpMatrix3 matrix;

      if (! get_number (r->args, "angleDeg", &angle_deg) ||
          angle_deg < -360.0 || angle_deg > 360.0)
        return invalid (r, "angleDeg");
      if (GIMP_IS_GROUP_LAYER (layer))
        return fail (r, "INVALID_TARGET", "Rotate requires an individual layer", "layerId");
      if (gimp_item_is_content_locked (target, NULL) || gimp_item_is_position_locked (target, NULL))
        return fail (r, "TARGET_LOCKED", "Layer content or position is locked", "layerId");
      if (fabs (angle_deg) < 0.01 || fabs (angle_deg) == 360.0)
        return TRUE;
      gimp_item_get_offset (target, &ox, &oy);
      lw = gimp_item_get_width (target);
      lh = gimp_item_get_height (target);
      cx = ox + lw * 0.5;
      cy = oy + lh * 0.5;
      rad = angle_deg * G_PI / 180.0;
      gimp_matrix3_identity (&matrix);
      gimp_matrix3_translate (&matrix, -cx, -cy);
      gimp_matrix3_rotate (&matrix, rad);
      gimp_matrix3_translate (&matrix, cx, cy);
      if (! filter_transform_fits (r, target, &matrix)) return FALSE;
      gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_TRANSFORM, "Rotate layer");
      if (! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
        gimp_layer_add_alpha (layer);
      gimp_item_transform (target, gimp_get_user_context (r->doc->image->gimp),
                           &matrix, GIMP_TRANSFORM_FORWARD,
                           GIMP_INTERPOLATION_CUBIC,
                           GIMP_TRANSFORM_RESIZE_ADJUST, NULL);
      if (gimp_item_parasite_find (target, SHAPE_PARASITE_NAME) ||
          gimp_item_parasite_find (target, NC_FILTER_MASK))
        {
          GimpMatrix3 change;
          GimpInterpolationType interp = GIMP_INTERPOLATION_CUBIC;

          gimp_matrix3_identity (&change);
          gimp_matrix3_translate (&change, ox, oy);
          gimp_matrix3_mult (&matrix, &change);
          gimp_matrix3_translate (&change, -gimp_item_get_offset_x (target), -gimp_item_get_offset_y (target));
          transform_source_placement (target, &change, &interp);
          transform_filter_mask (target, lw, lh, &change, interp);
        }
      gimp_image_undo_group_end (r->doc->image);
    }
  else if (str_eq (r->command, "layer.rename"))
    {
      const gchar *name = get_string (r->args, "name");
      GError      *error = NULL;

      if (! valid_name (name))
        return invalid (r, "name");
      if (str_eq (gimp_object_get_name (layer), name))
        return TRUE;
      if (! gimp_item_rename (target, name, &error))
        return native_error (r, error, "name");
    }
  else if (str_eq (r->command, "layer.reorder"))
    {
      GimpLayer *parent;
      gint       position;

      if (! layer_destination (r, layer, &parent, &position))
        return FALSE;
      if (json_object_has_member (r->args, "layerIds"))
        return move_layer_set (r, layer, parent, position);
      if (parent == gimp_layer_get_parent (layer) && position == gimp_item_get_index (target))
        return TRUE;
      if (! gimp_image_reorder_item (r->doc->image, target, GIMP_ITEM (parent),
                                     position, TRUE, "Reorder layer"))
        return fail (r, "FAILED", "Cannot reorder layer", "layerId");
    }
  else if (str_eq (r->command, "layer.setMode"))
    {
      GPtrArray *targets = resolve_target_layers (r, layer, FALSE);
      gint       mode;
      gboolean   preview_only = FALSE;
      gint       baseline = 0;
      guint      i;

      if (! targets)
        return FALSE;
      if (! enum_by_nick (GIMP_TYPE_LAYER_MODE, get_string (r->args, "mode"), &mode))
        {
          g_ptr_array_unref (targets);
          return invalid (r, "mode");
        }
      for (i = 0; i < targets->len; i++)
        {
          GimpLayer           *l = g_ptr_array_index (targets, i);
          GimpLayerModeContext ctx = GIMP_IS_GROUP_LAYER (l) ?
                                     GIMP_LAYER_MODE_CONTEXT_GROUP : GIMP_LAYER_MODE_CONTEXT_LAYER;
          if ((mode == GIMP_LAYER_MODE_PASS_THROUGH ||
               ! gimp_layer_mode_is_composite_mode_mutable (mode)) &&
              gimp_layer_get_composite_mode (l) == GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP)
            {
              g_ptr_array_unref (targets);
              return fail (r, "INVALID_ARGUMENT",
                           "Disable clipping before switching to this blend mode", "mode");
            }
          if (! (gimp_layer_mode_get_context (mode) & ctx))
            {
              g_ptr_array_unref (targets);
              return invalid (r, "mode");
            }
        }
      if (json_object_has_member (r->args, "preview") &&
          ! get_bool (r->args, "preview", &preview_only))
        {
          g_ptr_array_unref (targets);
          return invalid (r, "preview");
        }
      if (! preview_only && json_object_has_member (r->args, "baselineMode"))
        {
          if (! enum_by_nick (GIMP_TYPE_LAYER_MODE, get_string (r->args, "baselineMode"), &baseline))
            {
              g_ptr_array_unref (targets);
              return invalid (r, "baselineMode");
            }
          if (layer)
            {
              GimpLayerModeContext base_ctx = GIMP_IS_GROUP_LAYER (layer) ?
                                              GIMP_LAYER_MODE_CONTEXT_GROUP : GIMP_LAYER_MODE_CONTEXT_LAYER;
              if (! (gimp_layer_mode_get_context (baseline) & base_ctx))
                {
                  g_ptr_array_unref (targets);
                  return invalid (r, "baselineMode");
                }
            }
          else
            {
              for (i = 0; i < targets->len; i++)
                {
                  GimpLayer           *l = g_ptr_array_index (targets, i);
                  GimpLayerModeContext ctx = GIMP_IS_GROUP_LAYER (l) ?
                                             GIMP_LAYER_MODE_CONTEXT_GROUP : GIMP_LAYER_MODE_CONTEXT_LAYER;
                  if (! (gimp_layer_mode_get_context (baseline) & ctx))
                    {
                      g_ptr_array_unref (targets);
                      return invalid (r, "baselineMode");
                    }
                }
            }
        }

      if (preview_only)
        {
          gboolean any_changed = FALSE, any_restored = FALSE;
          if (! r->doc->mode_preview_baselines)
            r->doc->mode_preview_baselines = g_hash_table_new_full (g_direct_hash, g_direct_equal, NULL, g_free);
          for (i = 0; i < targets->len; i++)
            {
              GimpLayer *l = g_ptr_array_index (targets, i);
              gint       lid = gimp_item_get_id (GIMP_ITEM (l));
              gpointer   key = GINT_TO_POINTER (lid);

              ModeBaseline *base = g_hash_table_lookup (r->doc->mode_preview_baselines, key);

              if (base && base->mode == mode)
                {
                  restore_mode_baseline (l, base);
                  g_hash_table_remove (r->doc->mode_preview_baselines, key);
                  any_restored = TRUE;
                  any_changed = TRUE;
                  continue;
                }
              if (! base && gimp_layer_get_mode (l) != mode)
                {
                  base = g_new (ModeBaseline, 1);
                  base->mode = gimp_layer_get_mode (l);
                  base->blend_space = gimp_layer_get_blend_space (l);
                  base->composite_space = gimp_layer_get_composite_space (l);
                  base->composite_mode = gimp_layer_get_composite_mode (l);
                  g_hash_table_insert (r->doc->mode_preview_baselines, key, base);
                }
              if (gimp_layer_get_mode (l) != mode)
                {
                  set_layer_mode_preserving_clip (l, (GimpLayerMode) mode, FALSE, FALSE);
                  any_changed = TRUE;
                }
            }
          g_ptr_array_unref (targets);
          if (any_restored && g_hash_table_size (r->doc->mode_preview_baselines) == 0)
            json_object_set_boolean_member (r->data, "restoredPreview", TRUE);
          if (! any_changed)
            return TRUE;
        }
      else
        {
          guint changed_count = 0;

          /* The worker restored each actual baseline before validation. Never
           * apply a caller's single baselineMode to a heterogeneous selection.
           */
          for (i = 0; i < targets->len; i++)
            {
              GimpLayer *l = g_ptr_array_index (targets, i);
              if (gimp_layer_get_mode (l) != mode)
                changed_count++;
            }
          if (changed_count == 0)
            {
              g_ptr_array_unref (targets);
              json_object_set_boolean_member (r->data, "committed", FALSE);
              return TRUE;
            }
          if (changed_count > 1)
            gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_ITEM_PROPERTIES,
                                         "Set layers blend mode");
          for (i = 0; i < targets->len; i++)
            {
              GimpLayer *l = g_ptr_array_index (targets, i);
              if (gimp_layer_get_mode (l) != mode)
                set_layer_mode_preserving_clip (l, (GimpLayerMode) mode, TRUE, changed_count > 1);
            }
          if (changed_count > 1)
            gimp_image_undo_group_end (r->doc->image);
          g_ptr_array_unref (targets);
        }
    }
  else if (str_eq (r->command, "layer.alignCenter"))
    {
      GimpImage *image = r->doc->image;
      gint       x, y, dx, dy;

      if (gimp_item_is_position_locked (target, NULL))
        return fail (r, "TARGET_LOCKED", "Layer position is locked", "layerId");
      gimp_item_get_offset (target, &x, &y);
      dx = (gimp_image_get_width (image) - gimp_item_get_width (target)) / 2 - x;
      dy = (gimp_image_get_height (image) - gimp_item_get_height (target)) / 2 - y;
      if (! dx && ! dy)
        return TRUE;
      gimp_item_translate (target, dx, dy, TRUE);
    }
  else if (str_eq (r->command, "layer.translate"))
    {
      GPtrArray *targets;
      gint64     dx, dy;
      guint      i;

      if (! get_int (r->args, "dx", &dx) || dx < -32768 || dx > 32768)
        return invalid (r, "dx");
      if (! get_int (r->args, "dy", &dy) || dy < -32768 || dy > 32768)
        return invalid (r, "dy");
      targets = resolve_target_layers (r, layer, TRUE);
      if (! targets)
        return FALSE;
      if (! dx && ! dy)
        {
          g_ptr_array_unref (targets);
          return TRUE;
        }
      for (i = 0; i < targets->len; i++)
        {
          GimpItem *it = GIMP_ITEM (g_ptr_array_index (targets, i));
          if (layer_structure_locked (GIMP_LAYER (it)) || gimp_item_is_position_locked (it, NULL))
            {
              g_ptr_array_unref (targets);
              return fail (r, "TARGET_LOCKED", "Layer content or position is locked", "layerId");
            }
        }
      if (targets->len > 1)
        gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_ITEM_DISPLACE, "Move layers");
      for (i = 0; i < targets->len; i++)
        {
          GimpItem *it = GIMP_ITEM (g_ptr_array_index (targets, i));
          gimp_item_translate (it, (gint) dx, (gint) dy, TRUE);
        }
      if (targets->len > 1)
        gimp_image_undo_group_end (r->doc->image);
      g_ptr_array_unref (targets);
    }
  else if (str_eq (r->command, "layer.setVisibility"))
    {
      if (! get_bool (r->args, "visible", &value))
        return invalid (r, "visible");
      if (gimp_item_get_visible (target) == value)
        return TRUE;
      if (! gimp_item_set_visible (target, value, TRUE))
        return fail (r, "TARGET_LOCKED", "Layer visibility is locked", "layerId");
    }
  else
    {
      target = component (r, layer);
      if (! target)
        return FALSE;
      if (! get_bool (r->args, "locked", &value))
        return invalid (r, "locked");
      if (! value && gimp_item_parasite_find (target, NC_PATH_TYPE))
        return fail (r,"TARGET_LOCKED","Rasterize path type before painting","layerId");
      if (! value && GIMP_IS_LAYER_MASK (target) && parasite_string (target, NC_VECTOR))
        return fail (r,"TARGET_LOCKED","Unlink the vector mask before painting","layerId");
      if (! value && gimp_item_parasite_find (target, NC_FILL_META))
        return fail (r, "TARGET_LOCKED", "Edit the fill or rasterize the fill layer first", "layerId");
      if (! value && gimp_item_parasite_find (target, SMART_META))
        return fail (r, "TARGET_LOCKED", "Edit contents or rasterize this Smart Object first", "layerId");
      if (gimp_item_get_lock_content (target) == value)
        return TRUE;
      gimp_item_set_lock_content (target, value, FALSE);
      r->doc->metadata_dirty = TRUE;
    }
  r->doc->revision++;
  return TRUE;
}

static gboolean
change_mask (Request   *r,
             GimpLayer *layer)
{
  GimpLayerMask *mask = gimp_layer_get_mask (layer);
  gboolean       value = FALSE;

  if (str_eq (r->command, "mask.add") || str_eq (r->command, "mask.delete") ||
      str_eq (r->command, "mask.invert"))
    {
      if (mask && gimp_item_get_lock_content (GIMP_ITEM (mask)))
        return fail (r, "TARGET_LOCKED", "Mask content is locked", "layerId");
      if (gimp_next_mask_locked (layer))
        return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
    }

  if (str_eq (r->command, "mask.add"))
    {
      const gchar    *init = optional_string (r->args, "init", "white");
      gboolean        replace = FALSE;
      gboolean        replacing;
      gboolean        invert_selection = FALSE;
      GimpAddMaskType type;
      GError         *error = NULL;

      if (json_object_has_member (r->args, "replace") &&
          ! get_bool (r->args, "replace", &replace))
        return invalid (r, "replace");
      if (mask && ! replace)
        return invalid (r, "layerId");
      if (g_strcmp0 (init, "white") == 0)
        type = GIMP_ADD_MASK_WHITE;
      else if (g_strcmp0 (init, "black") == 0)
        type = GIMP_ADD_MASK_BLACK;
      else if (g_strcmp0 (init, "alpha") == 0)
        type = GIMP_ADD_MASK_ALPHA;
      else if (g_strcmp0 (init, "selection") == 0)
        type = GIMP_ADD_MASK_SELECTION;
      else if (g_strcmp0 (init, "selection-inverted") == 0)
        {
          type = GIMP_ADD_MASK_SELECTION;
          invert_selection = TRUE;
        }
      else
        return invalid (r, "init");

      if (type == GIMP_ADD_MASK_SELECTION &&
          gimp_channel_is_empty (gimp_image_get_mask (r->doc->image)))
        return fail (r, "INVALID_TARGET", "No active selection to convert into a mask", "init");

      replacing = mask && replace;
      if (replacing)
        {
          if (! gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_MASK, "Replace layer mask"))
            return fail (r, "FAILED", "Cannot protect the existing layer mask", "layerId");
          gimp_layer_apply_mask (layer, GIMP_MASK_DISCARD, TRUE);
        }
      mask = gimp_layer_create_mask (layer, type, NULL);
      if (mask && invert_selection)
        gimp_channel_invert (GIMP_CHANNEL (mask), FALSE);
      if (! mask || ! gimp_layer_add_mask (layer, mask, FALSE, TRUE, &error))
        {
          g_clear_object (&mask);
          if (replacing)
            {
              gimp_image_undo_group_end (r->doc->image);
              if (! gimp_image_undo (r->doc->image))
                {
                  g_clear_error (&error);
                  r->doc->revision++;
                  return fail (r, "FAILED", "Could not restore the previous layer mask", "layerId");
                }
            }
          return native_error (r, error, "layerId");
        }
      if (replacing)
        gimp_image_undo_group_end (r->doc->image);
      set_id (r->data, "maskId", "mask", gimp_item_get_id (GIMP_ITEM (mask)));
    }
  else if (! mask)
    return fail (r, "INVALID_TARGET", "Layer has no mask", "layerId");
  else if (str_eq (r->command, "mask.delete"))
    {
      GeglBuffer *before;

      if (json_object_has_member (r->args, "apply") && ! get_bool (r->args, "apply", &value))
        return invalid (r, "apply");
      if (value && GIMP_IS_GROUP_LAYER (layer))
        return invalid (r, "apply");
      if (value && is_live_adjustment (layer))
        return fail (r, "INVALID_TARGET", "Rasterize the adjustment before applying its mask", "layerId");
      if (value && gimp_item_parasite_find (GIMP_ITEM (layer), NC_FILL_META))
        return fail (r, "TARGET_LOCKED", "Rasterize the fill before applying its mask", "layerId");
      if (value && gimp_item_parasite_find (GIMP_ITEM (layer), SMART_META))
        return fail (r, "TARGET_LOCKED", "Rasterize the Smart Object before applying its mask", "layerId");
      before = value ? begin_shape_edit (GIMP_ITEM (layer), "Apply layer mask") : NULL;
      gimp_layer_apply_mask (layer, value ? GIMP_MASK_APPLY : GIMP_MASK_DISCARD, TRUE);
      end_shape_edit (GIMP_ITEM (layer), before);
    }
  else if (str_eq (r->command, "mask.setShow"))
    {
      if (! get_bool (r->args, "show", &value))
        return invalid (r, "show");
      gimp_layer_set_show_mask (layer, value, FALSE);
      return TRUE; /* Inspection changes the projection only. */
    }
  else if (str_eq (r->command, "mask.invert"))
    {
      gimp_channel_invert (GIMP_CHANNEL (mask), TRUE);
    }
  else
    {
      if (! get_bool (r->args, "disabled", &value))
        return invalid (r, "disabled");
      if (gimp_layer_get_apply_mask (layer) == ! value)
        return TRUE;
      gimp_layer_set_apply_mask (layer, ! value, TRUE);
    }
  r->doc->revision++;
  return TRUE;
}

static gboolean
history_list (Request *r)
{
  GimpImage     *image = r->doc->image;
  GimpUndoStack *undo_stack = gimp_image_get_undo_stack (image);
  GimpUndoStack *redo_stack = gimp_image_get_redo_stack (image);
  JsonArray     *undo_arr = json_array_new ();
  JsonArray     *redo_arr = json_array_new ();
  gint           i, n;

  /* Top of stack is child index 0 in GimpList. */
  n = undo_stack && undo_stack->undos ? gimp_container_get_n_children (undo_stack->undos) : 0;
  for (i = 0; i < n && i < 64; i++)
    {
      GimpObject *obj = gimp_container_get_child_by_index (undo_stack->undos, i);
      JsonObject *entry = json_object_new ();

      json_object_set_int_member (entry, "undoId", undo_entry_id (GIMP_UNDO (obj)));
      json_object_set_int_member (entry, "steps", i + 1);
      json_object_set_string_member (entry, "label",
                                     obj && gimp_object_get_name (obj) ? gimp_object_get_name (obj) : "Edit");
      json_array_add_object_element (undo_arr, entry);
    }

  n = redo_stack && redo_stack->undos ? gimp_container_get_n_children (redo_stack->undos) : 0;
  for (i = 0; i < n && i < 64; i++)
    {
      GimpObject *obj = gimp_container_get_child_by_index (redo_stack->undos, i);
      JsonObject *entry = json_object_new ();

      json_object_set_int_member (entry, "undoId", undo_entry_id (GIMP_UNDO (obj)));
      json_object_set_int_member (entry, "steps", i + 1);
      json_object_set_string_member (entry, "label",
                                     obj && gimp_object_get_name (obj) ? gimp_object_get_name (obj) : "Edit");
      json_array_add_object_element (redo_arr, entry);
    }

  json_object_set_array_member (r->data, "undo", undo_arr);
  json_object_set_array_member (r->data, "redo", redo_arr);
  return TRUE;
}

typedef struct
{
  gint   count;
  guchar before[GIMP_IMAGE_COLORMAP_SIZE];
  guchar after[GIMP_IMAGE_COLORMAP_SIZE];
} ProfilePalette;

typedef struct
{
  GimpColorRenderingIntent intent;
  gboolean                 bpc;
} ProofSettings;

static ProofSettings
proof_settings (GimpImage *image)
{
  return (ProofSettings) { gimp_image_get_simulation_intent (image),
                           gimp_image_get_simulation_bpc (image) };
}

/* GIMP records the proof profile in history but only persists the two
 * rendering options. Swap those with the image when this entry moves. */
static void
remember_proof_settings (GimpImage     *image,
                         GimpUndo      *previous,
                         ProofSettings  settings)
{
  GimpUndo *entry = gimp_undo_stack_peek (gimp_image_get_undo_stack (image));

  if (entry && entry != previous)
    g_object_set_data_full (G_OBJECT (entry), "nc-proof-settings",
                            g_memdup2 (&settings, sizeof settings), g_free);
}

gboolean
replay_history_step (GimpImage *image,
                     gboolean   redo)
{
  GimpUndoStack  *stack = redo ? gimp_image_get_redo_stack (image) : gimp_image_get_undo_stack (image);
  GimpUndo       *entry = gimp_undo_stack_peek (stack);
  ProfilePalette *palette = entry ? g_object_get_data (G_OBJECT (entry), "nc-profile-palette") : NULL;
  ProofSettings  *proof = entry ? g_object_get_data (G_OBJECT (entry), "nc-proof-settings") : NULL;
  gboolean        success;

  /* Replaying an item parasite (shape, style, recipe, etc.) reattaches
   * it with push_undo=FALSE. GIMP 3.2.8 nevertheless tries to end an
   * undo group for an undoable parasite. Freeze recording during replay
   * so these callbacks cannot modify the stack being traversed. */
  gimp_image_undo_freeze (image);
  success = redo ? gimp_image_redo (image) : gimp_image_undo (image);
  if (success && palette)
    gimp_next_restore_colormap (image, redo ? palette->after : palette->before, palette->count);
  if (success && proof)
    {
      ProofSettings current = proof_settings (image);

      gimp_image_set_simulation_intent (image, proof->intent);
      gimp_image_set_simulation_bpc (image, proof->bpc);
      *proof = current;
    }
  gimp_image_undo_thaw (image);
  return success;
}

static gboolean
history_jump (Request *r)
{
  Document    *doc = r->doc;
  GimpImage   *image = doc->image;
  const gchar *dir = get_string (r->args, "direction");
  gint64       steps = 1;
  gboolean     redo;
  gint64       i;

  if (! dir || (! str_eq (dir, "undo") && ! str_eq (dir, "redo")))
    return invalid (r, "direction");
  if (! get_int (r->args, "steps", &steps) || steps < 1 || steps > 128)
    return invalid (r, "steps");

  cancel_interaction (doc);
  redo = str_eq (dir, "redo");
  {
    gboolean moved = FALSE;

    for (i = 0; i < steps; i++)
      {
        GimpUndoStack *stack = redo ? gimp_image_get_redo_stack (image) : gimp_image_get_undo_stack (image);

        if (! gimp_undo_stack_peek (stack))
          break;
        if (! replay_history_step (image, redo))
          {
            if (moved)
              doc->revision++;
            return fail (r, "FAILED", "Cannot jump through history", "steps");
          }
        moved = TRUE;
      }
    if (moved)
      doc->revision++;
  }
  return TRUE;
}

static gboolean
history (Request *r)
{
  Document      *doc = r->doc;
  GimpImage     *image = doc->image;
  gboolean       redo = str_eq (r->command, "history.redo");
  GimpUndoStack *stack;

  cancel_interaction (doc);
  stack = redo ? gimp_image_get_redo_stack (image) : gimp_image_get_undo_stack (image);
  /* The native calls also return TRUE for an empty stack. */
  if (gimp_undo_stack_peek (stack))
    {
      if (! replay_history_step (image, redo))
        return fail (r, "FAILED", "Cannot move through history", "history");
      doc->revision++;
    }
  return TRUE;
}

void
start_interaction (Request     *r,
                   const gchar *key,
                   const gchar *prefix)
{
  r->doc->interaction = g_strdup_printf ("%s-%" G_GUINT64_FORMAT, prefix,
                                         ++r->worker->next_interaction);
  json_object_set_string_member (r->data, key, r->doc->interaction);
}

gboolean
check_interaction (Request     *r,
                   const gchar *key,
                   gboolean     active)
{
  if (! active || g_strcmp0 (r->doc->interaction, get_string (r->args, key)) != 0)
    return fail (r, "STALE_INTERACTION", "No matching active interaction", key);

  json_object_set_string_member (r->data, key, r->doc->interaction);
  return TRUE;
}

static gboolean
opacity_command (Request *r)
{
  Document *doc = r->doc;

  if (! check_interaction (r, "gestureId", doc->opacity != NULL))
    return FALSE;

  if (str_eq (r->command, "opacity.update"))
    {
      gdouble value;
      guint   i;

      if (! get_number (r->args, "opacity", &value) || value < 0.0 || value > 1.0)
        return invalid (r, "opacity");
      doc->opacity_updated = TRUE;
      gimp_next_opacity_update (doc->opacity, value);
      if (doc->opacity_targets)
        {
          for (i = 0; i < doc->opacity_targets->len; i++)
            {
              OpacityTarget *t = &g_array_index (doc->opacity_targets, OpacityTarget, i);
              if (t->layer && gimp_item_is_attached (GIMP_ITEM (t->layer)))
                gimp_layer_set_opacity (t->layer, value, FALSE);
            }
          gimp_image_flush (doc->image);
        }
      json_object_set_double_member (r->data, "opacity", gimp_layer_get_opacity (doc->opacity_layer));
    }
  else if (str_eq (r->command, "opacity.cancel"))
    {
      cancel_interaction (doc);
      json_object_set_boolean_member (r->data, "canceled", TRUE);
    }
  else
    {
      if (! doc->opacity_updated)
        {
          /* Zero-drag click-release: never overwrite non-primary layers or push a spurious undo step. */
          cancel_interaction (doc);
          json_object_set_boolean_member (r->data, "committed", FALSE);
          return TRUE;
        }
      if (doc->opacity_targets && doc->opacity_targets->len > 0)
        {
          GimpLayer *primary = doc->opacity_layer;
          gdouble    final_val = gimp_layer_get_opacity (primary);
          gdouble    primary_baseline = doc->baseline;
          guint      changed_count = (final_val != primary_baseline) ? 1u : 0u;
          guint      i;

          for (i = 0; i < doc->opacity_targets->len; i++)
            {
              OpacityTarget *t = &g_array_index (doc->opacity_targets, OpacityTarget, i);
              if (t->layer && gimp_item_is_attached (GIMP_ITEM (t->layer)) &&
                  final_val != t->baseline)
                changed_count++;
            }

          /* Restore all baselines without undo, then commit all changed layers in ONE undo step. */
          g_clear_pointer (&doc->opacity, gimp_next_opacity_cancel);
          for (i = 0; i < doc->opacity_targets->len; i++)
            {
              OpacityTarget *t = &g_array_index (doc->opacity_targets, OpacityTarget, i);
              if (t->layer && gimp_item_is_attached (GIMP_ITEM (t->layer)))
                gimp_layer_set_opacity (t->layer, t->baseline, FALSE);
            }

          if (changed_count > 0)
            {
              if (changed_count > 1)
                gimp_image_undo_group_start (doc->image, GIMP_UNDO_GROUP_ITEM_PROPERTIES,
                                             "Set layers opacity");
              if (final_val != primary_baseline && gimp_item_is_attached (GIMP_ITEM (primary)))
                gimp_layer_set_opacity (primary, final_val, TRUE);
              for (i = 0; i < doc->opacity_targets->len; i++)
                {
                  OpacityTarget *t = &g_array_index (doc->opacity_targets, OpacityTarget, i);
                  if (t->layer && gimp_item_is_attached (GIMP_ITEM (t->layer)) &&
                      final_val != t->baseline)
                    gimp_layer_set_opacity (t->layer, final_val, TRUE);
                }
              if (changed_count > 1)
                gimp_image_undo_group_end (doc->image);
              gimp_image_flush (doc->image);
              doc->revision++;
            }
          clear_opacity_targets (doc, FALSE);
          doc->opacity_layer = NULL;
          doc->opacity_updated = FALSE;
          g_clear_pointer (&doc->interaction, g_free);
          json_object_set_boolean_member (r->data, "committed", changed_count > 0);
        }
      else
        {
          gboolean changed = gimp_layer_get_opacity (doc->opacity_layer) != doc->baseline;

          g_clear_pointer (&doc->opacity, gimp_next_opacity_commit);
          doc->opacity_layer = NULL;
          doc->opacity_updated = FALSE;
          g_clear_pointer (&doc->interaction, g_free);
          if (changed)
            doc->revision++;
          json_object_set_boolean_member (r->data, "committed", changed);
        }
    }
  return TRUE;
}

static gboolean
filter_values (Request          *r,
               const FilterSpec *spec,
               gboolean          begin,
               FilterValues     *values)
{
  JsonNode   *node = json_object_get_member (r->args, "properties");
  JsonObject *props = r->args;
  guint       i, supplied = 0;

  if (! spec)
    return invalid (r, "operation");
  if (node)
    {
      if (! JSON_NODE_HOLDS_OBJECT (node))
        return invalid (r, "properties");
      props = json_node_get_object (node);
    }

  values->count = 0;
  for (i = 0; i < MAX_FILTER_PROPERTIES && spec->properties[i].key; i++)
    {
      const FilterProperty *prop = &spec->properties[i];
      gdouble               value = prop->initial;

      if (node && json_object_has_member (r->args, prop->key))
        return invalid (r, prop->key);
      if (json_object_has_member (props, prop->key))
        {
          if (! get_number (props, prop->key, &value) ||
              value < prop->minimum || value > prop->maximum)
            return invalid (r, prop->key);
          supplied++;
        }
      else if (! begin)
        continue; /* A partial update keeps the other node properties. */

      values->names[values->count] = prop->name;
      values->values[values->count++] = value;
    }
  if ((spec->properties[0].key != NULL && ! values->count) ||
      (node && supplied != json_object_get_size (props)))
    return invalid (r, "properties");
  return TRUE;
}

/* Levels uses GIMP's serializable config. The original gegl:levels operation
 * remains available for older XCFs, which use a different transfer curve. */
GimpLevelsConfig *
new_levels (void)
{
  return g_object_new (GIMP_TYPE_LEVELS_CONFIG,
                       "trc",          GIMP_TRC_NON_LINEAR,
                       "clamp-input",  TRUE,
                       "clamp-output", TRUE,
                       NULL);
}

static gboolean
parse_level_row (JsonObject       *row,
                 GimpLevelsConfig *config,
                 guint             index)
{
  const gchar *keys[] = { "inLow", "inHigh", "gamma", "outLow", "outHigh" };
  gdouble     *values[] = { config->low_input, config->high_input, config->gamma,
                             config->low_output, config->high_output };
  guint        count = index == 0 && json_object_has_member (row, "levelChannels");

  for (guint i = 0; i < G_N_ELEMENTS (keys); i++)
    if (json_object_has_member (row, keys[i]))
      {
        gdouble value;
        if (! get_number (row, keys[i], &value) ||
            (i == 2 ? value < 0.1 || value > 10.0 : value < 0.0 || value > 1.0))
          return FALSE;
        values[i][index] = value;
        count++;
      }

  return count == json_object_get_size (row) &&
         config->low_input[index] < config->high_input[index];
}

static GObject *
parse_levels (Request  *r,
              GeglNode *node)
{
  JsonNode         *member = json_object_get_member (r->args, "properties");
  GimpLevelsConfig *config = NULL;
  JsonObject       *props;
  JsonObject       *channels;
  guint             count = 0;

  if (node)
    {
      GimpLevelsConfig *previous = NULL;
      gegl_node_get (node, "config", &previous, NULL);
      if (previous)
        {
          config = GIMP_LEVELS_CONFIG (gimp_config_duplicate (GIMP_CONFIG (previous)));
          g_object_unref (previous);
        }
    }
  if (! config) config = new_levels ();
  if (! member && ! node) return G_OBJECT (config);
  if (! member || ! JSON_NODE_HOLDS_OBJECT (member)) goto bad;
  props = json_node_get_object (member);
  if (! parse_level_row (props, config, 0)) goto bad;

  /* A master-only change keeps RGB settings. Supplying levelChannels replaces
   * the complete RGB map so reset and Hold Compare can send an empty object. */
  member = json_object_get_member (props, "levelChannels");
  if (! member) return G_OBJECT (config);
  if (! JSON_NODE_HOLDS_OBJECT (member)) goto bad;
  channels = json_node_get_object (member);
  for (guint i = 1; i <= 3; i++)
    {
      JsonNode *entry = json_object_get_member (channels, curve_channels[i]);

      config->low_input[i] = config->low_output[i] = 0.0;
      config->high_input[i] = config->high_output[i] = config->gamma[i] = 1.0;
      if (! entry) continue;
      if (! JSON_NODE_HOLDS_OBJECT (entry) ||
          ! parse_level_row (json_node_get_object (entry), config, i)) goto bad;
      count++;
    }
  if (count == json_object_get_size (channels)) return G_OBJECT (config);

bad:
  g_object_unref (config);
  invalid (r, "properties");
  return NULL;
}

static gboolean
set_curve_points (GimpCurvesConfig *config,
                  gint              channel,
                  JsonNode         *member)
{
  JsonArray        *points;
  gdouble           xy[34];
  guint             i, count;
  GimpCurvesConfig *spline;

  if (! member || ! JSON_NODE_HOLDS_ARRAY (member))
    return FALSE;
  points = json_node_get_array (member);
  count = json_array_get_length (points);
  if (count < 2 || count > 17)
    return FALSE;
  for (i = 0; i < count; i++)
    {
      JsonNode  *point = json_array_get_element (points, i);
      JsonArray *pair;
      gdouble   *p = xy + 2 * i;

      if (! JSON_NODE_HOLDS_ARRAY (point))
        return FALSE;
      pair = json_node_get_array (point);
      if (json_array_get_length (pair) != 2 ||
          ! node_number (json_array_get_element (pair, 0), &p[0]) ||
          ! node_number (json_array_get_element (pair, 1), &p[1]) ||
          p[0] < 0 || p[0] > 1 || p[1] < 0 || p[1] > 1 ||
          (i && p[0] <= xy[2 * (i - 1)]))
        return FALSE;
    }

  spline = GIMP_CURVES_CONFIG (gimp_curves_config_new_spline (channel, xy, count));
  g_object_set (config, "channel", channel, "curve", spline->curve[channel], NULL);
  g_object_unref (spline);
  return TRUE;
}

static GObject *
parse_curves (Request  *r,
              GeglNode *node)
{
  JsonNode         *member = json_object_get_member (r->args, "properties");
  JsonObject       *props = r->args;
  const gchar      *name;
  gint              channel;
  GimpCurvesConfig *config = NULL;

  if (member)
    {
      if (! JSON_NODE_HOLDS_OBJECT (member)) goto bad;
      props = json_node_get_object (member);
      if (json_object_get_size (props) != 1 + json_object_has_member (props, "channel") +
          json_object_has_member (props, "channels"))
        goto bad;
    }
  name = optional_string (props, "channel", "value");
  for (channel = 0; curve_channels[channel]; channel++)
    if (g_strcmp0 (name, curve_channels[channel]) == 0) break;
  if (! curve_channels[channel]) goto bad;
  member = json_object_get_member (props, "channels");
  if (node && ! member)
    {
      GimpCurvesConfig *previous = NULL;

      /* Single-channel edits keep the other splines. Never mutate undo data. */
      gegl_node_get (node, "config", &previous, NULL);
      if (previous)
        {
          config = GIMP_CURVES_CONFIG (gimp_config_duplicate (GIMP_CONFIG (previous)));
          g_object_unref (previous);
        }
    }
  if (! config) config = g_object_new (GIMP_TYPE_CURVES_CONFIG, NULL);
  if (member)
    {
      JsonObject *channels;
      guint count = 0;

      if (! JSON_NODE_HOLDS_OBJECT (member)) goto bad;
      channels = json_node_get_object (member);
      for (gint i = 0; curve_channels[i]; i++)
        {
          JsonNode *points = json_object_get_member (channels, curve_channels[i]);
          if (! points) continue;
          if (! set_curve_points (config, i, points)) goto bad;
          count++;
        }
      if (count != json_object_get_size (channels)) goto bad;
    }
  if (! set_curve_points (config, channel, json_object_get_member (props, "points"))) goto bad;
  return G_OBJECT (config);

bad:
  g_clear_object (&config);
  invalid (r, "properties");
  return NULL;
}

static gboolean
parse_cb_triplet (JsonObject *obj,
                  gdouble    *cr,
                  gdouble    *mg,
                  gdouble    *yb)
{
  gdouble v;

  if (json_object_has_member (obj, "cyanRed"))
    {
      if (! node_number (json_object_get_member (obj, "cyanRed"), &v))
        return FALSE;
      *cr = CLAMP (v, -1.0, 1.0);
    }
  if (json_object_has_member (obj, "magentaGreen"))
    {
      if (! node_number (json_object_get_member (obj, "magentaGreen"), &v))
        return FALSE;
      *mg = CLAMP (v, -1.0, 1.0);
    }
  if (json_object_has_member (obj, "yellowBlue"))
    {
      if (! node_number (json_object_get_member (obj, "yellowBlue"), &v))
        return FALSE;
      *yb = CLAMP (v, -1.0, 1.0);
    }
  return TRUE;
}

static GObject *
parse_color_balance (Request  *r,
                     GeglNode *node)
{
  JsonNode               *member = json_object_get_member (r->args, "properties");
  JsonObject             *props = r->args;
  GimpColorBalanceConfig *config = NULL;
  gint                    active_range = GIMP_TRANSFER_MIDTONES;
  gint                    i;

  if (member)
    {
      if (! JSON_NODE_HOLDS_OBJECT (member))
        goto bad;
      props = json_node_get_object (member);
    }

  if (node)
    {
      GimpColorBalanceConfig *previous = NULL;

      /* Never edit the old config in place; native filter undo retains it. */
      gegl_node_get (node, "config", &previous, NULL);
      if (previous)
        {
          config = GIMP_COLOR_BALANCE_CONFIG (gimp_config_duplicate (GIMP_CONFIG (previous)));
          active_range = (gint) config->range;
          g_object_unref (previous);
        }
    }
  if (! config)
    config = g_object_new (GIMP_TYPE_COLOR_BALANCE_CONFIG, NULL);

  if (json_object_has_member (props, "ranges"))
    {
      JsonNode *rm = json_object_get_member (props, "ranges");
      JsonObject *robj;

      if (! JSON_NODE_HOLDS_OBJECT (rm))
        goto bad;
      robj = json_node_get_object (rm);
      for (i = 0; i < 3; i++)
        {
          if (json_object_has_member (robj, color_balance_ranges[i]))
            {
              JsonNode *em = json_object_get_member (robj, color_balance_ranges[i]);
              if (! JSON_NODE_HOLDS_OBJECT (em))
                goto bad;
              if (! parse_cb_triplet (json_node_get_object (em),
                                      &config->cyan_red[i],
                                      &config->magenta_green[i],
                                      &config->yellow_blue[i]))
                goto bad;
            }
        }
    }

  if (json_object_has_member (props, "range"))
    {
      const gchar *rname = get_string (props, "range");
      gint         found = -1;

      for (i = 0; i < 3; i++)
        if (rname && str_eq (rname, color_balance_ranges[i]))
          found = i;
      if (found < 0)
        goto bad;
      active_range = found;
    }

  if (active_range < 0 || active_range > 2)
    active_range = GIMP_TRANSFER_MIDTONES;

  if (! parse_cb_triplet (props,
                          &config->cyan_red[active_range],
                          &config->magenta_green[active_range],
                          &config->yellow_blue[active_range]))
    goto bad;

  if (json_object_has_member (props, "preserveLuminosity"))
    {
      JsonNode *pm = json_object_get_member (props, "preserveLuminosity");
      if (! JSON_NODE_HOLDS_VALUE (pm) || json_node_get_value_type (pm) != G_TYPE_BOOLEAN)
        goto bad;
      config->preserve_luminosity = json_node_get_boolean (pm);
    }

  g_object_set (config,
                "range", (GimpTransferMode) active_range,
                "cyan-red", config->cyan_red[active_range],
                "magenta-green", config->magenta_green[active_range],
                "yellow-blue", config->yellow_blue[active_range],
                "preserve-luminosity", config->preserve_luminosity,
                NULL);
  return G_OBJECT (config);

bad:
  g_clear_object (&config);
  invalid (r, "properties");
  return NULL;
}

static gboolean
update_filter (Request            *r,
               GimpDrawableFilter *filter,
               gboolean            preview)
{
  GeglNode         *node = gimp_drawable_filter_get_operation (filter);
  const FilterSpec *spec = filter_spec (gegl_node_get_operation (node));
  FilterValues      props;
  GError           *error = NULL;
  gboolean          ok;

  if (spec && (str_eq (spec->operation, "gimp:curves") ||
               str_eq (spec->operation, "gimp:levels") ||
               str_eq (spec->operation, "gimp:color-balance")))
    {
      g_autoptr (GObject) config = str_eq (spec->operation, "gimp:curves") ? parse_curves (r, node) :
                                   str_eq (spec->operation, "gimp:levels") ? parse_levels (r, node) :
                                   parse_color_balance (r, node);
      GimpDrawable       *drawable = gimp_drawable_filter_get_drawable (filter);

      if (! config)
        return FALSE;
      if (! preview &&
          ! gimp_image_undo_push_filter_modified (r->doc->image, gimp_object_get_name (filter),
                                                 drawable, filter))
        return fail (r, "FAILED",
                     "Cannot record filter configuration revision",
                     "filterId");
      gegl_node_set (node, "config", config, NULL);
      gimp_drawable_filter_apply (filter, NULL);
      gimp_image_flush (r->doc->image);
      return TRUE;
    }
  if (! filter_values (r, spec, FALSE, &props))
    return FALSE;
  if (preview)
    ok = gimp_next_filter_preview_update_doubles (filter, props.names, props.values,
                                                  props.count, &error);
  else
    ok = gimp_next_filter_revise_doubles (filter, props.names, props.values,
                                          props.count, &error);
  return ok || native_error (r, error, preview ? "previewId" : "filterId");
}

static gboolean
prepare_live_filter (Request *r, GimpDrawable *drawable, GimpDrawableFilter **out)
{
  const FilterSpec *spec = filter_spec (get_string (r->args, "operation"));
  const gchar      *name;
  FilterValues      props;
  GError           *error = NULL;
  g_autoptr (GObject) config = NULL;

  if (spec && str_eq (spec->operation, "gimp:levels"))
    {
      config = parse_levels (r, NULL);
      if (! config) return FALSE;
    }
  else if (spec && str_eq (spec->operation, "gimp:curves"))
    {
      config = parse_curves (r, NULL);
      if (! config)
        return FALSE;
    }
  else if (spec && str_eq (spec->operation, "gimp:color-balance"))
    {
      config = parse_color_balance (r, NULL);
      if (! config)
        return FALSE;
    }
  else if (! filter_values (r, spec, TRUE, &props))
    return FALSE;
  name = optional_string (r->args, "name", spec->label);
  if (! name)
    return invalid (r, "name");

  if (config)
    *out = gimp_next_filter_preview_config (r->worker->session, drawable,
                                                       spec->operation, name, config, &error);
  else
    *out = gimp_next_filter_preview_begin (r->worker->session, drawable,
                                                      spec->operation, name, props.names,
                                                      props.values, props.count, &error);
  if (! *out)
    return native_error (r, error, "operation");

  return TRUE;
}

static gboolean
preview_begin (Request *r, GimpDrawable *drawable)
{
  if (! prepare_live_filter (r, drawable, &r->doc->preview)) return FALSE;
  /* Keep the preview out of snapshots until commit makes it persistent. */
  gimp_drawable_filter_set_temporary (r->doc->preview, TRUE);
  start_interaction (r, "previewId", "preview");
  return TRUE;
}

static gboolean
preview_command (Request *r)
{
  Document *doc = r->doc;

  if (! check_interaction (r, "previewId", doc->preview != NULL))
    return FALSE;
  if (str_eq (r->command, "filter.previewUpdate"))
    return update_filter (r, doc->preview, TRUE);
  else if (str_eq (r->command, "filter.previewAbort"))
    {
      cancel_interaction (doc);
      json_object_set_boolean_member (r->data, "aborted", TRUE);
    }
  else
    {
      gboolean committed;

      /* Native filter undo requires a non-temporary filter. */
      gimp_drawable_filter_set_temporary (doc->preview, FALSE);
      committed = gimp_next_filter_commit_live (doc->preview);
      set_id (r->data, "filterId", "filter", gimp_drawable_filter_get_id (doc->preview));
      g_clear_object (&doc->preview);
      g_clear_pointer (&doc->interaction, g_free);
      if (! committed)
        return fail (r, "FAILED", "Cannot commit live filter", "previewId");
      doc->revision++;
    }
  return TRUE;
}

static gboolean
change_filter (Request      *r,
               GimpDrawable *drawable)
{
  GimpDrawableFilter *filter = lookup_filter (r, drawable);

  if (! filter)
    return FALSE;

  set_id (r->data, "filterId", "filter", gimp_drawable_filter_get_id (filter));
  if (str_eq (r->command, "filter.remove"))
    {
      if (! gimp_next_filter_remove (filter))
        return fail (r, "FAILED", "Cannot record filter removal", "filterId");
    }
  else if (str_eq (r->command, "filter.setVisible"))
    {
      gboolean visible;

      if (! get_bool (r->args, "visible", &visible))
        return invalid (r, "visible");
      if (visible == gimp_filter_get_active (GIMP_FILTER (filter)))
        return TRUE;

      /* 3.2.8's GIMP_UNDO_FILTER_MODIFIED does not store the active flag.
       * Use the same active/update path as the native filter editor.
       */
      gimp_filter_set_active (GIMP_FILTER (filter), visible);
      r->doc->metadata_dirty = TRUE;
      gimp_drawable_update (drawable, 0, 0, -1, -1);
    }
  else if (json_object_has_member (r->args, "direction"))
    {
      const gchar *dir = get_string (r->args, "direction");
      gboolean ok = str_eq (dir, "up") ? gimp_drawable_raise_filter (drawable, GIMP_FILTER (filter)) :
                    str_eq (dir, "down") && gimp_drawable_lower_filter (drawable, GIMP_FILTER (filter));
      if (! ok) return invalid (r, "direction");
    }
  else if (json_object_has_member (r->args, "blendMode") || json_object_has_member (r->args, "opacity"))
    {
      gint mode = gimp_drawable_filter_get_paint_mode (filter);
      gdouble opacity = gimp_drawable_filter_get_opacity (filter);
      if (json_object_has_member (r->args, "blendMode") &&
          (! enum_by_nick (GIMP_TYPE_LAYER_MODE, get_string (r->args, "blendMode"), &mode) ||
           (mode != GIMP_LAYER_MODE_REPLACE && ! (gimp_layer_mode_get_context (mode) & GIMP_LAYER_MODE_CONTEXT_FILTER))))
        return invalid (r, "blendMode");
      if (json_object_has_member (r->args, "opacity") &&
          (! get_number (r->args, "opacity", &opacity) || opacity < 0 || opacity > 1))
        return invalid (r, "opacity");
      if (! gimp_image_undo_push_filter_modified (r->doc->image, "Filter blending options", drawable, filter))
        return fail (r, "FAILED", "Cannot record filter options", "filterId");
      gimp_drawable_filter_set_opacity (filter, opacity);
      gimp_drawable_filter_set_mode (filter, mode, GIMP_LAYER_COLOR_SPACE_AUTO,
                                      GIMP_LAYER_COLOR_SPACE_AUTO, GIMP_LAYER_COMPOSITE_AUTO);
      gimp_drawable_filter_apply (filter, NULL);
      gimp_drawable_update (drawable, 0, 0, -1, -1);
    }
  else if (! update_filter (r, filter, FALSE))
    return FALSE;
  r->doc->revision++;
  return TRUE;
}

void
parse_hex_rgb (const gchar *hex,
               gdouble     *r,
               gdouble     *g,
               gdouble     *b)
{
  guint rv = 255, gv = 255, bv = 255;

  if (hex && hex[0] == '#' && strlen (hex) == 7)
    sscanf (hex + 1, "%2x%2x%2x", &rv, &gv, &bv);
  *r = rv / 255.0;
  *g = gv / 255.0;
  *b = bv / 255.0;
}

typedef struct
{
  GimpItem *item;
  gint      origin;
  gint      extent;
} AlignItem;

static gint
cmp_align_origin (gconstpointer a, gconstpointer b)
{
  const AlignItem *ia = a;
  const AlignItem *ib = b;

  return (ia->origin > ib->origin) - (ia->origin < ib->origin);
}

static gboolean
align_layers (Request *r)
{
  GimpImage *image = r->doc->image;
  const gchar *alignment = get_string (r->args, "alignment");
  gboolean multi = json_object_has_member (r->args, "layerIds");
  gboolean horizontal = str_eq (alignment, "left") || str_eq (alignment, "centerH") ||
                        str_eq (alignment, "right") || str_eq (alignment, "distributeH");
  gboolean distribute = str_eq (alignment, "distributeH") || str_eq (alignment, "distributeV");
  gboolean center = str_eq (alignment, "centerH") || str_eq (alignment, "centerV");
  gboolean end = str_eq (alignment, "right") || str_eq (alignment, "bottom");
  g_autoptr (GPtrArray) targets = NULL;
  g_autoptr (GArray) items = g_array_new (FALSE, FALSE, sizeof (AlignItem));
  GimpLayer *primary = NULL;
  gint origin = 0;
  gint extent = horizontal ? gimp_image_get_width (image) : gimp_image_get_height (image);
  gint first = G_MAXINT, last = G_MININT, largest = 0;
  gint64 total = 0, preceding = 0;
  gboolean moved = FALSE;

  if (! horizontal && ! str_eq (alignment, "top") && ! center && ! end && ! distribute)
    return invalid (r, "alignment");
  if (! multi && ! (primary = lookup_layer (r, "layerId"))) return FALSE;

  /* A selected child already moves with its group. Resolve each root once
   * and check the entire selection before moving anything. */
  targets = resolve_target_layers (r, primary, TRUE);
  if (! targets) return FALSE;
  for (guint i = 0; i < targets->len; i++)
    {
      GimpItem *item = g_ptr_array_index (targets, i);
      AlignItem ai;

      if (gimp_item_is_position_locked (item, NULL))
        return fail (r, "TARGET_LOCKED", "Layer position is locked", multi ? "layerIds" : "layerId");
      ai.item = item;
      ai.origin = horizontal ? gimp_item_get_offset_x (item) : gimp_item_get_offset_y (item);
      ai.extent = horizontal ? gimp_item_get_width (item) : gimp_item_get_height (item);
      first = MIN (first, ai.origin);
      last = MAX (last, ai.origin + ai.extent);
      largest = MAX (largest, ai.extent);
      total += ai.extent;
      g_array_append_val (items, ai);
    }

  if (json_object_has_member (r->args, "relativeTo") &&
      ! JSON_NODE_HOLDS_NULL (json_object_get_member (r->args, "relativeTo")))
    {
      GimpLayer *rel = lookup_layer (r, "relativeTo");
      if (! rel) return FALSE;
      origin = horizontal ? gimp_item_get_offset_x (GIMP_ITEM (rel)) : gimp_item_get_offset_y (GIMP_ITEM (rel));
      extent = horizontal ? gimp_item_get_width (GIMP_ITEM (rel)) : gimp_item_get_height (GIMP_ITEM (rel));
    }
  else if (items->len > 1)
    {
      origin = first;
      extent = last - first;
      if (center)
        {
          /* Center the largest layer first. Its bounds become the new
           * selection bounds, so centering again cannot shift odd-sized
           * siblings by another pixel. */
          origin += (extent - largest) / 2;
          extent = largest;
        }
    }

  if (distribute)
    {
      if (items->len < 3) return TRUE;
      g_array_sort (items, cmp_align_origin);
    }
  for (guint i = 0; i < items->len; i++)
    {
      AlignItem *ai = &g_array_index (items, AlignItem, i);
      gint desired = origin;
      gint delta;

      if (distribute)
        {
          /* Round each absolute position once, without accumulating
           * rounding errors from fractional gaps. */
          desired = llround (origin + preceding + (gdouble) (extent - total) * i / (items->len - 1));
          preceding += ai->extent;
        }
      else if (center)
        desired += (extent - ai->extent) / 2;
      else if (end)
        desired += extent - ai->extent;

      delta = desired - ai->origin;
      if (! delta) continue;
      if (! moved) gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_ITEM_DISPLACE, "Align layers");
      gimp_item_translate (ai->item, horizontal ? delta : 0, horizontal ? 0 : delta, TRUE);
      moved = TRUE;
    }
  if (moved)
    {
      gimp_image_undo_group_end (image);
      r->doc->revision++;
    }
  return TRUE;
}

/* Selection bounds can cover a layer that lies entirely in a hole.
 * Examine only their intersection and stop at the first affected pixel.
 * Moving or clearing pixels also needs non-zero source alpha. */
static gboolean
selection_hits_target (GimpItem *item, gboolean require_pixels)
{
  GimpChannel *selection = gimp_image_get_mask (gimp_item_get_image (item));
  gboolean selected = ! gimp_channel_is_empty (selection);
  gboolean alpha = require_pixels && gimp_drawable_has_alpha (GIMP_DRAWABLE (item));
  GeglBufferIterator *iter;
  GeglRectangle rect;

  if (! selected && ! alpha) return TRUE;
  if (! gimp_item_mask_intersect (item, &rect.x, &rect.y, &rect.width, &rect.height))
    return FALSE;
  if (selected)
    {
      GeglRectangle region = rect;
      region.x += gimp_item_get_offset_x (item);
      region.y += gimp_item_get_offset_y (item);
      iter = gegl_buffer_iterator_new (gimp_drawable_get_buffer (GIMP_DRAWABLE (selection)),
                                       &region, 0, babl_format ("Y float"),
                                       GEGL_ACCESS_READ, GEGL_ABYSS_NONE, alpha ? 2 : 1);
      if (alpha)
        gegl_buffer_iterator_add (iter, gimp_drawable_get_buffer (GIMP_DRAWABLE (item)),
                                  &rect, 0, babl_format ("A float"), GEGL_ACCESS_READ, GEGL_ABYSS_NONE);
    }
  else
    iter = gegl_buffer_iterator_new (gimp_drawable_get_buffer (GIMP_DRAWABLE (item)),
                                     &rect, 0, babl_format ("A float"), GEGL_ACCESS_READ, GEGL_ABYSS_NONE, 1);
  while (gegl_buffer_iterator_next (iter))
    {
      const gfloat *coverage = iter->items[0].data;
      const gfloat *opacity = selected && alpha ? iter->items[1].data : NULL;
      for (gint i = 0; i < iter->length; i++)
        if (coverage[i] > 0 && (! opacity || opacity[i] > 0))
          {
            gegl_buffer_iterator_stop (iter);
            return TRUE;
          }
    }
  return FALSE;
}

static gboolean
move_selection_content (Request *r)
{
  GimpImage   *image = r->doc->image;
  GimpChannel *selection = gimp_image_get_mask (image);
  GimpContext *context = gimp_get_user_context (image->gimp);
  gint64       dx = 0, dy = 0;
  gboolean     detach = FALSE;
  gboolean     outline_only = FALSE;

  if (! get_int (r->args, "dx", &dx) || dx < -32768 || dx > 32768)
    return invalid (r, "dx");
  if (! get_int (r->args, "dy", &dy) || dy < -32768 || dy > 32768)
    return invalid (r, "dy");
  if (json_object_has_member (r->args, "detach") &&
      ! get_bool (r->args, "detach", &detach))
    return invalid (r, "detach");
  if (json_object_has_member (r->args, "translateOutlineOnly") &&
      ! get_bool (r->args, "translateOutlineOnly", &outline_only))
    return invalid (r, "translateOutlineOnly");
  if (gimp_channel_is_empty (selection))
    return fail (r, "NO_SELECTION", "No active selection to move", "selection");
  if (! dx && ! dy && ! detach)
    return TRUE;

  if (outline_only)
    {
      gimp_item_translate (GIMP_ITEM (selection), (gint) dx, (gint) dy, TRUE);
      r->doc->revision++;
      return TRUE;
    }

  {
    g_autoptr (GeglBuffer) before = NULL;
    GimpLayer     *layer = lookup_layer (r, "layerId");
    GList         *drawables;
    GimpLayer     *floating;
    GeglBuffer    *saved_sel = NULL;
    GError        *error = NULL;
    gint           img_w = gimp_image_get_width (image);
    gint           img_h = gimp_image_get_height (image);

    if (! layer)
      return FALSE;
    if (requires_rasterization (layer))
      return fail (r, "INVALID_TARGET", "Moving selected pixels requires a raster layer", "layerId");
    if (gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
      return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");

    if (gimp_layer_is_alpha_locked (layer, NULL))
      return fail (r, "TARGET_LOCKED", "Unlock transparency before moving selected pixels", "layerId");
    if (! selection_hits_target (GIMP_ITEM (layer), TRUE))
      return fail (r, "NO_SELECTION", "The selection contains no pixels on this layer", "selection");

    if (! detach)
      saved_sel = gegl_buffer_dup (gimp_drawable_get_buffer (GIMP_DRAWABLE (selection)));

    before = capture_shape_pixels (GIMP_ITEM (layer));
    gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_FS_FLOAT,
                                 detach ? "Lift selected pixels to layer" : "Move selected pixels");
    if (! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
      gimp_layer_add_alpha (layer);
    drawables = g_list_prepend (NULL, GIMP_DRAWABLE (layer));
    floating = gimp_selection_float (GIMP_SELECTION (selection), drawables, context,
                                     TRUE, (gint) dx, (gint) dy, &error);
    g_list_free (drawables);
    if (! floating)
      {
        gimp_image_undo_group_end (image);
        g_clear_object (&saved_sel);
        return native_error (r, error, "layerId");
      }

    if (detach)
      {
        if (! floating_sel_to_layer (floating, &error))
          {
            floating_sel_anchor (floating);
            gimp_image_undo_group_end (image);
            return native_error (r, error, "layerId");
          }
        gimp_item_rename (GIMP_ITEM (floating), "Moved Selection", NULL);
        set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (floating)));
      }
    else
      {
        GeglBuffer    *sel_buf;
        GeglRectangle  src_rect = { 0, 0, img_w, img_h };
        GeglRectangle  dst_rect = { (gint) dx, (gint) dy, img_w, img_h };

        floating_sel_anchor (floating);
        gimp_image_undo_push_mask (image, NULL, selection);
        sel_buf = gimp_drawable_get_buffer (GIMP_DRAWABLE (selection));
        gegl_buffer_clear (sel_buf, NULL);
        gegl_buffer_copy (saved_sel, &src_rect, GEGL_ABYSS_NONE, sel_buf, &dst_rect);
        gimp_drawable_update (GIMP_DRAWABLE (selection), 0, 0, -1, -1);
      }

    finish_shape_pixels (GIMP_ITEM (layer), before);
    gimp_image_undo_group_end (image);
    g_clear_object (&saved_sel);
  }
  r->doc->revision++;
  return TRUE;
}

static gboolean
stroke_selection (Request *r)
{
  GeglBuffer *before;
  GimpImage         *image = r->doc->image;
  GimpChannel       *selection = gimp_image_get_mask (image);
  GimpLayer         *layer = lookup_layer (r, "layerId");
  const gchar       *hex = optional_string (r->args, "colorHex", "#ffffff");
  gdouble            width = 3.0;
  GimpStrokeOptions *options;
  GeglColor         *color;
  GList             *drawables;
  GError            *error = NULL;
  gboolean           success;

  if (! layer)
    return FALSE;
  if (gimp_channel_is_empty (selection))
    return fail (r, "NO_SELECTION", "No active selection to outline", "selection");
  if (requires_rasterization (layer))
    return fail (r, "INVALID_TARGET", "Outline selection requires a raster layer", "layerId");
  if (gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
    return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
  if (! valid_hex (hex))
    return invalid (r, "colorHex");
  if (json_object_has_member (r->args, "lineWidth") &&
      (! get_number (r->args, "lineWidth", &width) || width < 0.5 || width > 200.0))
    return invalid (r, "lineWidth");

  options = gimp_stroke_options_new (image->gimp, NULL, FALSE);
  color = gegl_color_new (hex);
  gimp_context_set_foreground (GIMP_CONTEXT (options), color);
  g_object_unref (color);
  g_object_set (options, "width", width, NULL);
  drawables = g_list_prepend (NULL, GIMP_DRAWABLE (layer));
  before = begin_shape_edit (GIMP_ITEM (layer), "Stroke Selection");
  success = gimp_item_stroke (GIMP_ITEM (selection), drawables,
                              gimp_get_user_context (image->gimp),
                              options, NULL, TRUE, NULL, &error);
  end_shape_edit (GIMP_ITEM (layer), before);
  g_list_free (drawables);
  g_object_unref (options);
  if (! success)
    return native_error (r, error, "layerId");
  r->doc->revision++;
  return TRUE;
}

/* Hit-testing uses the same post-filter coverage as the layer renderer. */
static gdouble
clip_opacity_at (GimpLayer *layer,
                 gint       x,
                 gint       y)
{
  GeglNode              *source = g_object_get_data (G_OBJECT (layer), "nc-clip-src");
  g_autoptr (GeglBuffer) buffer = NULL;
  gdouble                alpha = 0.0;

  if (source)
    gegl_node_get (source, "buffer", &buffer, NULL);
  if (buffer)
    gegl_buffer_sample (buffer, x, y, NULL, &alpha, babl_format ("Y double"),
                        GEGL_SAMPLER_NEAREST, GEGL_ABYSS_NONE);
  return alpha;
}

static GimpLayer *
pick_layer_in_container (GimpContainer *layers,
                         gdouble        x,
                         gdouble        y,
                         gdouble        parent_coverage, JsonArray *hits)
{
  gint i;

  for (i = 0; layers && i < gimp_container_get_n_children (layers); i++)
    {
      GimpLayer     *layer = GIMP_LAYER (gimp_container_get_child_by_index (layers, i));
      GimpItem      *item = GIMP_ITEM (layer);
      GimpContainer *children;
      gint           ox, oy, lx, ly;
      gdouble        coverage = parent_coverage;

      if (! gimp_item_get_visible (item) || gimp_layer_get_opacity (layer) <= 0.005)
        continue;
      gimp_item_get_offset (item, &ox, &oy);
      if (x < ox || x >= ox + gimp_item_get_width (item) ||
          y < oy || y >= oy + gimp_item_get_height (item))
        continue;
      lx = (gint) floor (x) - ox;
      ly = (gint) floor (y) - oy;
      if (gimp_layer_get_composite_mode (layer) == GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP)
        coverage *= clip_opacity_at (layer, lx, ly);
      children = gimp_viewable_get_children (GIMP_VIEWABLE (layer));
      /* Groups and text bypass the leaf alpha test. Respect their masks
       * while retaining the text hit area between letters. */
      if ((children || gimp_item_is_text_layer (item)) &&
          gimp_layer_get_mask (layer) && gimp_layer_get_apply_mask (layer))
        coverage *= gimp_pickable_get_opacity_at (GIMP_PICKABLE (gimp_layer_get_mask (layer)), lx, ly);
      if (coverage < 0.05)
        continue;
      if (children)
        {
          GimpLayer *hit = pick_layer_in_container (children, x, y, coverage, hits);

          if (hit && !hits) return hit;
          continue;
        }
      if (gimp_item_is_text_layer (item) ||
          coverage * gimp_pickable_get_opacity_at (GIMP_PICKABLE (layer), lx, ly) >= 0.05)
        {
          g_autofree gchar *id = NULL;
          if (!hits) return layer;
          id = g_strdup_printf ("layer-%d", gimp_item_get_id (item));
          json_array_add_string_element (hits, id);
        }
    }
  return NULL;
}

static gboolean
pick_layer_at (Request *r)
{
  gdouble    x = 0, y = 0;
  GimpLayer *hit;
  gboolean   all = FALSE;

  if (! get_number (r->args, "x", &x) || ! get_number (r->args, "y", &y))
    return invalid (r, "coords");
  if (json_object_has_member (r->args, "all") && !get_bool (r->args, "all", &all))
    return invalid (r, "all");
  if (all)
    {
      JsonArray *hits = json_array_new ();
      pick_layer_in_container (gimp_image_get_layers (r->doc->image), x, y, 1.0, hits);
      json_object_set_array_member (r->data, "layerIds", hits);
    }
  hit = pick_layer_in_container (gimp_image_get_layers (r->doc->image), x, y, 1.0, NULL);
  if (hit)
    set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (hit)));
  else
    json_object_set_null_member (r->data, "layerId");
  return TRUE;
}

/* A selected group already contains its selected descendants. Moving them
 * a second time would detach them from the group's masks and blend mode.
 * Traverse the native stack once, independent of click order or duplicate IDs.
 */
static gboolean
ordered_layer_roots (Request   *r,
                     guint      limit,
                     GPtrArray *roots)
{
  GimpImage             *image = r->doc->image;
  JsonNode              *node = json_object_get_member (r->args, "layerIds");
  JsonArray             *ids;
  g_autoptr (GHashTable) selected = g_hash_table_new (g_direct_hash, g_direct_equal);
  GList                 *stack, *iter;
  guint                  n, i;

  if (! node || ! JSON_NODE_HOLDS_ARRAY (node))
    return invalid (r, "layerIds");
  ids = json_node_get_array (node);
  n = json_array_get_length (ids);
  if (n < 1 || n > limit)
    return invalid (r, "layerIds");

  for (i = 0; i < n; i++)
    {
      const gchar *id = array_string (ids, i);
      GimpLayer   *layer;

      if (! id)
        return invalid (r, "layerIds");
      layer = find_layer (image, id);
      if (! layer)
        return fail (r, "INVALID_TARGET", "Layer not found in document", "layerIds");
      g_hash_table_add (selected, layer);
    }

  stack = gimp_image_get_layer_list (image);
  for (iter = stack; iter; iter = iter->next)
    {
      GimpLayer *layer = iter->data;
      GimpLayer *parent;

      if (! g_hash_table_contains (selected, layer))
        continue;
      for (parent = gimp_layer_get_parent (layer); parent; parent = gimp_layer_get_parent (parent))
        if (g_hash_table_contains (selected, parent))
          break;
      if (! parent)
        g_ptr_array_add (roots, layer);
    }
  g_list_free (stack);

  if (! roots->len)
    return invalid (r, "layerIds");
  return TRUE;
}

static gboolean
group_selected_layers (Request *r)
{
  GimpImage            *image = r->doc->image;
  const gchar          *name = optional_string (r->args, "name", "Group");
  g_autoptr (GPtrArray) targets = g_ptr_array_new ();
  GimpLayer            *group, *first, *parent;
  gint                  insert_idx;
  guint                 i;

  if (! valid_name (name))
    return invalid (r, "name");
  if (! ordered_layer_roots (r, 128, targets))
    return FALSE;
  first = GIMP_LAYER (g_ptr_array_index (targets, 0));
  parent = gimp_layer_get_parent (first);
  insert_idx = gimp_item_get_index (GIMP_ITEM (first));

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Group layers");
  group = gimp_group_layer_new (image);
  gimp_object_set_name (GIMP_OBJECT (group), name);
  if (! gimp_image_add_layer (image, group, parent, insert_idx, TRUE))
    {
      g_object_unref (group);
      gimp_image_undo_group_end (image);
      return fail (r, "FAILED", "Cannot create group", "layerIds");
    }
  for (i = 0; i < targets->len; i++)
    {
      GimpItem *child = g_ptr_array_index (targets, i);

      if (child != GIMP_ITEM (group))
        gimp_image_reorder_item (image, child, GIMP_ITEM (group), (gint) i, TRUE, "Group layers");
    }
  gimp_image_undo_group_end (image);
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (group)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
mask_background (Request   *r,
                 GimpLayer *layer)
{
  GimpImage     *image = r->doc->image;
  GimpChannel   *selection = gimp_image_get_mask (image);
  GimpLayerMask *mask;
  GError        *error = NULL;

  if (gimp_layer_get_mask (layer))
    return invalid (r, "layerId");
  if (gimp_channel_is_empty (selection))
    return invalid (r, "selection");

  /* Only invert the detached mask. The selection undo must capture the
   * original background, and redo must attach the already inverted mask.
   */
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_MASK, "Mask background");
  mask = gimp_layer_create_mask (layer, GIMP_ADD_MASK_SELECTION, NULL);
  if (mask)
    {
      gimp_channel_invert (GIMP_CHANNEL (mask), FALSE);
      if (gimp_layer_add_mask (layer, mask, FALSE, TRUE, &error))
        gimp_channel_clear (selection, NULL, TRUE);
      else
        g_clear_object (&mask);
    }
  gimp_image_undo_group_end (image);
  if (! mask)
    return native_error (r, error, "layerId");

  set_id (r->data, "maskId", "mask", gimp_item_get_id (GIMP_ITEM (mask)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
select_contiguous (Request        *r,
                   GimpChannelOps  op)
{
  GimpImage    *image = r->doc->image;
  GimpChannel  *selection = gimp_image_get_mask (image);
  JsonObject   *args = r->args;
  GimpDrawable *drawable = GIMP_DRAWABLE (selection);
  gboolean      merged = FALSE, antialias = TRUE;
  gdouble       x, y, threshold = 15.0;
  gint          ox = 0, oy = 0;

  if (! get_number (args, "x", &x) || x < 0 || x >= gimp_image_get_width (image))
    return invalid (r, "x");
  if (! get_number (args, "y", &y) || y < 0 || y >= gimp_image_get_height (image))
    return invalid (r, "y");
  if (json_object_has_member (args, "threshold") &&
      (! get_number (args, "threshold", &threshold) || threshold < 0 || threshold > 255))
    return invalid (r, "threshold");
  if (json_object_has_member (args, "sampleMerged") && ! get_bool (args, "sampleMerged", &merged))
    return invalid (r, "sampleMerged");
  if (json_object_has_member (args, "antialias") && ! get_bool (args, "antialias", &antialias))
    return invalid (r, "antialias");

  /* With sample_merged, fuzzy select gets the image projection from the
   * drawable's image. Otherwise its seed is in drawable-local coordinates.
   */
  if (! merged)
    {
      GimpLayer *layer = NULL;

      if (json_object_has_member (args, "layerId"))
        {
          layer = lookup_layer (r, "layerId");
          if (! layer)
            return FALSE;
        }
      else
        {
          GList *layers = gimp_image_get_layer_list (image);
          GList *iter;

          for (iter = layers; iter; iter = iter->next)
            if (gimp_item_is_visible (iter->data))
              {
                layer = iter->data;
                break;
              }
          g_list_free (layers);
          if (! layer)
            return fail (r, "INVALID_TARGET", "No visible layer", "layerId");
        }
      drawable = GIMP_DRAWABLE (layer);
      gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
    }

  if (json_object_has_member (args, "global"))
    {
      gboolean global;
      if (!get_bool (args, "global", &global)) return invalid (r, "global");
      if (global)
        {
          GimpPickable *pick = merged ? GIMP_PICKABLE (image) : GIMP_PICKABLE (drawable);
          GList list = { drawable, NULL, NULL };
          GeglColor *color;
          gimp_pickable_flush (pick);
          color = gimp_pickable_get_color_at (pick, (gint) x - ox, (gint) y - oy);
          if (!color) return invalid (r, "coords");
          gimp_channel_select_by_color (selection, &list, merged, color, threshold / 255.0,
                                        TRUE, GIMP_SELECT_CRITERION_COMPOSITE, op, antialias, FALSE, 0, 0);
          g_object_unref (color);
          return TRUE;
        }
    }
  gimp_channel_select_fuzzy (selection, drawable, merged, (gint) x - ox, (gint) y - oy,
                             threshold / 255.0, TRUE, GIMP_SELECT_CRITERION_COMPOSITE,
                             FALSE, op, antialias, FALSE, 0.0, 0.0);
  return TRUE;
}

#include "gimp_next_selection_tools.inc"

static gboolean
change_selection (Request *r)
{
  JsonObject  *args = r->args;
  GimpChannel *selection = gimp_image_get_mask (r->doc->image);
  const gchar *cmd = r->command;
  gint         op;

  if (str_eq (cmd, "select.all"))
    {
      if (selection_is_all (selection))
        return TRUE;
      gimp_channel_all (selection, TRUE);
    }
  else if (str_eq (cmd, "select.clear"))
    {
      if (gimp_channel_is_empty (selection))
        return TRUE;
      gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_MASK, "Deselect");
      remember_selection (r->doc, selection);
      gimp_channel_clear (selection, NULL, TRUE);
      gimp_image_undo_group_end (r->doc->image);
    }
  else if (str_eq (cmd, "select.reselect"))
    {
      GeglBuffer *previous;

      if (! can_reselect (r->doc))
        return fail (r, "NO_SELECTION", "No previous selection", "selection");
      previous = gimp_drawable_get_buffer (GIMP_DRAWABLE (r->doc->last_selection));
      if (same_coverage (selection, previous))
        return TRUE;
      /* Combining clamps floating-point interpolation values, so a second
       * Reselect would change history and a later transform would drift. */
      gimp_channel_push_undo (selection, "Reselect");
      gimp_gegl_buffer_copy (previous, NULL, GEGL_ABYSS_NONE,
                             gimp_drawable_get_buffer (GIMP_DRAWABLE (selection)), NULL);
      gimp_drawable_update (GIMP_DRAWABLE (selection), 0, 0, -1, -1);
    }
  else if (str_eq (cmd, "select.invert"))
    gimp_channel_invert (selection, TRUE);
  else if (str_eq (cmd, "select.refine"))
    {
      const gchar *refine_mode = get_string (args, "mode");
      gdouble      radius = 4.0;

      if (gimp_channel_is_empty (selection))
        return fail (r, "NO_SELECTION", "No active selection to refine", "selection");
      if (str_eq (refine_mode, "transform"))
        {
          gint x, y, w, h;
          gint64 width, height, dx = 0, dy = 0;
          gdouble angle = 0;
          GimpMatrix3 matrix;
          if (! get_int (args, "width", &width) || width < 1 || width > 100000) return invalid (r, "width");
          if (! get_int (args, "height", &height) || height < 1 || height > 100000) return invalid (r, "height");
          if (json_object_has_member (args, "angle") && (! get_number (args, "angle", &angle) || fabs (angle) > 360))
            return invalid (r, "angle");
          if (json_object_has_member (args, "offsetX") && (! get_int (args, "offsetX", &dx) || dx < -100000 || dx > 100000))
            return invalid (r, "offsetX");
          if (json_object_has_member (args, "offsetY") && (! get_int (args, "offsetY", &dy) || dy < -100000 || dy > 100000))
            return invalid (r, "offsetY");
          if (! gimp_item_bounds (GIMP_ITEM (selection), &x, &y, &w, &h) || ! w || ! h)
            return invalid (r, "selection");
          gimp_matrix3_identity (&matrix);
          gimp_matrix3_translate (&matrix, -x - w*0.5, -y - h*0.5);
          gimp_matrix3_scale (&matrix, (gdouble) width/w, (gdouble) height/h);
          gimp_matrix3_rotate (&matrix, angle * G_PI / 180.0);
          gimp_matrix3_translate (&matrix, x + w*0.5 + dx, y + h*0.5 + dy);
          gimp_item_transform (GIMP_ITEM (selection), gimp_get_user_context (r->doc->image->gimp),
                               &matrix, GIMP_TRANSFORM_FORWARD, GIMP_INTERPOLATION_LINEAR,
                               GIMP_TRANSFORM_RESIZE_CLIP, NULL);
          r->doc->revision++;
          return TRUE;
        }
      if (! refine_mode || (! str_eq (refine_mode, "feather") &&
                            ! str_eq (refine_mode, "border") &&
                            ! str_eq (refine_mode, "smooth") &&
                            ! str_eq (refine_mode, "grow") &&
                            ! str_eq (refine_mode, "shrink")))
        return invalid (r, "mode");
      if (! get_number (args, "radius", &radius) || radius < 1.0 || radius > 200.0)
        return invalid (r, "radius");
      if (str_eq (refine_mode, "feather"))
        gimp_channel_feather (selection, radius, radius, TRUE, TRUE);
      else if (str_eq (refine_mode, "border"))
        gimp_channel_border (selection, llround (radius), llround (radius), GIMP_CHANNEL_BORDER_STYLE_SMOOTH, FALSE, TRUE);
      else if (str_eq (refine_mode, "smooth"))
        {
          gint size = llround (radius);
          gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_MASK, "Smooth selection");
          gimp_channel_shrink (selection, size, size, TRUE, TRUE);
          gimp_channel_grow (selection, size, size, TRUE);
          gimp_channel_grow (selection, size, size, TRUE);
          gimp_channel_shrink (selection, size, size, TRUE, TRUE);
          gimp_image_undo_group_end (r->doc->image);
        }
      else if (str_eq (refine_mode, "grow"))
        gimp_channel_grow (selection, (gint) llround (radius), (gint) llround (radius), TRUE);
      else
        gimp_channel_shrink (selection, (gint) llround (radius), (gint) llround (radius), FALSE, TRUE);
    }
  else if (! enum_by_nick (GIMP_TYPE_CHANNEL_OPS, optional_string (args, "mode", "replace"), &op))
    return invalid (r, "mode");
  else if (str_eq (cmd, "select.rect"))
    {
      gint64  x, y, w, h;
      gdouble feather = 0.0;

      if (! get_int (args, "x", &x) || x < G_MININT || x >= G_MAXINT)
        return invalid (r, "x");
      if (! get_int (args, "y", &y) || y < G_MININT || y >= G_MAXINT)
        return invalid (r, "y");
      if (! get_int (args, "width", &w) || w < 1 || w > G_MAXINT || x + w > G_MAXINT)
        return invalid (r, "width");
      if (! get_int (args, "height", &h) || h < 1 || h > G_MAXINT || y + h > G_MAXINT)
        return invalid (r, "height");
      if (json_object_has_member (args, "feather") &&
          (! get_number (args, "feather", &feather) || feather < 0 || feather > 500))
        return invalid (r, "feather");
      gimp_channel_select_rectangle (selection, x, y, w, h, op, feather > 0, feather, feather, TRUE);
    }
  else if (str_eq (cmd, "select.ellipse"))
    {
      gint64  x, y, w, h;
      gdouble feather = 0.0;

      if (! get_int (args, "x", &x) || x < G_MININT || x >= G_MAXINT)
        return invalid (r, "x");
      if (! get_int (args, "y", &y) || y < G_MININT || y >= G_MAXINT)
        return invalid (r, "y");
      if (! get_int (args, "width", &w) || w < 1 || w > G_MAXINT || x + w > G_MAXINT)
        return invalid (r, "width");
      if (! get_int (args, "height", &h) || h < 1 || h > G_MAXINT || y + h > G_MAXINT)
        return invalid (r, "height");
      if (json_object_has_member (args, "feather") &&
          (! get_number (args, "feather", &feather) || feather < 0 || feather > 500))
        return invalid (r, "feather");
      gimp_channel_select_ellipse (selection, x, y, w, h, op, TRUE,
                                   feather > 0, feather, feather, TRUE);
    }
  else if (str_eq (cmd, "select.fromLayerAlpha"))
    {
      GimpLayer *layer = lookup_layer (r, "layerId");
      gboolean   from_mask = FALSE;

      if (! layer)
        return FALSE;
      if (json_object_has_member (args, "fromMask") &&
          ! get_bool (args, "fromMask", &from_mask))
        return invalid (r, "fromMask");
      if (from_mask)
        {
          GimpLayerMask *mask = gimp_layer_get_mask (layer);
          gint           off_x = 0, off_y = 0;

          if (! mask)
            return fail (r, "NO_MASK", "Layer has no mask", "layerId");
          gimp_item_get_offset (GIMP_ITEM (layer), &off_x, &off_y);
          gimp_channel_select_channel (selection, "Mask to Selection",
                                       GIMP_CHANNEL (mask),
                                       off_x, off_y, op, FALSE, 0.0, 0.0);
        }
      else
        {
          gimp_channel_select_alpha (selection, GIMP_DRAWABLE (layer), op, FALSE, 0.0, 0.0);
        }
    }
  else if (str_eq (cmd, "select.contiguous"))
    {
      if (! select_contiguous (r, op))
        return FALSE;
    }
  else if (str_eq (cmd, "select.lasso"))
    {
      JsonNode              *node = json_object_get_member (args, "points");
      JsonArray             *arr;
      guint                  n, i;
      gdouble                feather = 0.0;
      g_autofree GimpVector2 *pts = NULL;

      if (! node || ! JSON_NODE_HOLDS_ARRAY (node))
        return invalid (r, "points");
      arr = json_node_get_array (node);
      n = json_array_get_length (arr);
      if (n < 3 || n > 4096)
        return invalid (r, "points");
      if (json_object_has_member (args, "feather") &&
          (! get_number (args, "feather", &feather) || feather < 0 || feather > 500))
        return invalid (r, "feather");
      pts = g_new (GimpVector2, n);
      for (i = 0; i < n; i++)
        {
          JsonNode   *el = json_array_get_element (arr, i);
          JsonObject *pt;

          if (! JSON_NODE_HOLDS_OBJECT (el))
            return invalid (r, "points");
          pt = json_node_get_object (el);
          if (! get_number (pt, "x", &pts[i].x) || ! get_number (pt, "y", &pts[i].y))
            return invalid (r, "points");
        }
      gimp_channel_select_polygon (selection, "Lasso Select", (gint) n, pts,
                                   op, TRUE, feather > 0, feather, feather, TRUE);
    }
  else
    return fail (r, "UNKNOWN_COMMAND", "Unknown protocol v1 command", "command");

  r->doc->revision++;
  return TRUE;
}

static gboolean
path_coordinate (JsonObject  *point,
                 const gchar *key,
                 gdouble     *value)
{
  return get_number (point, key, value) && fabs (*value) <= GIMP_MAX_IMAGE_SIZE;
}

static gboolean
read_contour (Request *r, GimpStroke **stroke)
{
  JsonNode             *node = json_object_get_member (r->args, "points");
  gboolean              closed = FALSE;
  JsonArray            *points;
  guint                 n, i;
  g_autofree GimpCoords *coords = NULL;

  if (json_object_has_member (r->args, "closed") && ! get_bool (r->args, "closed", &closed))
    return invalid (r, "closed");
  if (! node || ! JSON_NODE_HOLDS_ARRAY (node))
    return invalid (r, "points");
  points = json_node_get_array (node);
  n = json_array_get_length (points);
  if (n < 2 || n > 500)
    return invalid (r, "points");
  coords = g_new (GimpCoords, 3 * n);
  for (i = 0; i < n; i++)
    {
      JsonNode   *element = json_array_get_element (points, i);
      JsonObject *point;
      GimpCoords *p = coords + 3 * i;
      GimpCoords  anchor = GIMP_COORDS_DEFAULT_VALUES;

      if (! JSON_NODE_HOLDS_OBJECT (element))
        return invalid (r, "points");
      point = json_node_get_object (element);
      if (! path_coordinate (point, "x", &anchor.x) || ! path_coordinate (point, "y", &anchor.y))
        return invalid (r, "points");
      /* Native Bezier order is incoming control, anchor, outgoing control. */
      p[0] = p[1] = p[2] = anchor;
      if ((json_object_has_member (point, "handleInX") &&
           ! path_coordinate (point, "handleInX", &p[0].x)) ||
          (json_object_has_member (point, "handleInY") &&
           ! path_coordinate (point, "handleInY", &p[0].y)) ||
          (json_object_has_member (point, "handleOutX") &&
           ! path_coordinate (point, "handleOutX", &p[2].x)) ||
          (json_object_has_member (point, "handleOutY") &&
           ! path_coordinate (point, "handleOutY", &p[2].y)))
        return invalid (r, "points");
    }
  *stroke = gimp_bezier_stroke_new_from_coords (coords, n * 3, closed);
  return *stroke != NULL || invalid (r, "points");
}

static gboolean
create_path (Request *r)
{
  GimpImage *image = r->doc->image;
  const gchar *name = optional_string (r->args, "name", "Path");
  GimpPath *path;
  GimpStroke *stroke;
  if (! valid_name (name)) return invalid (r, "name");
  if (! read_contour (r, &stroke)) return FALSE;
  path = gimp_path_new (image, name);
  gimp_path_stroke_add (path, stroke);
  g_object_unref (stroke);
  gimp_item_set_visible (GIMP_ITEM (path), TRUE, FALSE);
  if (! gimp_image_add_path (image, path, NULL, 0, TRUE))
    {
      g_object_unref (path);
      return fail (r, "FAILED", "Cannot add path", "points");
    }
  set_id (r->data, "pathId", "path", gimp_item_get_id (GIMP_ITEM (path)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
stroke_path (Request  *r,
             GimpPath *path)
{
  GeglBuffer *before;
  GimpLayer         *layer = lookup_layer (r, "layerId");
  const gchar       *hex = optional_string (r->args, "colorHex", "#ffffff");
  gdouble            width = 2.0;
  GimpStrokeOptions *options;
  GeglColor         *color;
  GError            *error = NULL;
  gboolean           success;

  if (! layer)
    return FALSE;
  if (requires_rasterization (layer))
    return fail (r, "INVALID_TARGET", "Stroke requires a raster layer", "layerId");
  if (gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
    return fail (r, "TARGET_LOCKED", "Content locked", "layerId");
  if (! valid_hex (hex))
    return invalid (r, "colorHex");
  if (json_object_has_member (r->args, "lineWidth") &&
      (! get_number (r->args, "lineWidth", &width) || width < 0.5 || width > 200))
    return invalid (r, "lineWidth");
  options = gimp_stroke_options_new (r->doc->image->gimp, NULL, FALSE);
  color = gegl_color_new (hex);
  gimp_context_set_foreground (GIMP_CONTEXT (options), color);
  g_object_unref (color);
  g_object_set (options, "width", width, NULL);
  before = begin_shape_edit (GIMP_ITEM (layer), "Stroke Path");
  success = gimp_drawable_stroke_path (GIMP_DRAWABLE (layer), options, path, TRUE, &error);
  end_shape_edit (GIMP_ITEM (layer), before);
  g_object_unref (options);
  return success || native_error (r, error, "pathId");
}

static gboolean
change_path (Request *r)
{
  GimpImage *image = r->doc->image;
  gint       id = parse_id (get_string (r->args, "pathId"), "path-");
  GimpItem  *item = id ? gimp_item_get_by_id (image->gimp, id) : NULL;

  if (! GIMP_IS_PATH (item) || gimp_item_get_image (item) != image || ! gimp_item_is_attached (item))
    return fail (r, "INVALID_TARGET", "Path not found in document", "pathId");
  if (str_eq (r->command, "path.delete"))
    {
      if (path_in_use (image,item)) return fail (r,"INVALID_TARGET","Unlink the layers that use this path first","pathId");
      gimp_image_remove_path (image, GIMP_PATH (item), TRUE, NULL);
    }
  else if (str_eq (r->command, "path.toSelection"))
    {
      gint op;

      if (! enum_by_nick (GIMP_TYPE_CHANNEL_OPS, optional_string (r->args, "mode", "replace"), &op))
        return invalid (r, "mode");
      gimp_item_to_selection (item, op, TRUE, FALSE, 0, 0);
    }
  else if (! stroke_path (r, GIMP_PATH (item)))
    return FALSE;
  r->doc->revision++;
  return TRUE;
}

/* Read the final bounds rather than predicting per-group rounding.
 * Store IDs because scaling or trimming may remove a layer. */
typedef struct
{
  gint id, x, y, width, height;
} SourceFrame;

static GArray *
source_frames (GimpImage *image)
{
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  GArray *frames = g_array_new (FALSE, FALSE, sizeof (SourceFrame));

  for (GList *it = layers; it; it = it->next)
    {
      GimpItem *item = it->data;
      SourceFrame frame;

      if (! gimp_item_parasite_find (item, SHAPE_PARASITE_NAME) &&
          ! gimp_item_parasite_find (item, NC_FILL_META) &&
          ! gimp_item_parasite_find (item, NC_FILTER_MASK)) continue;
      frame.id = gimp_item_get_id (item);
      frame.width = gimp_item_get_width (item);
      frame.height = gimp_item_get_height (item);
      gimp_item_get_offset (item, &frame.x, &frame.y);
      g_array_append_val (frames, frame);
    }
  return frames;
}

static void
update_source_frames (GimpImage *image, GArray *frames, gint crop_x, gint crop_y,
                     const GimpInterpolationType *interp, const GimpMatrix3 *transform)
{
  for (guint i = 0; i < frames->len; i++)
    {
      SourceFrame f = g_array_index (frames, SourceFrame, i);
      GimpItem *item = gimp_item_get_by_id (image->gimp, f.id);
      GimpMatrix3 change;

      if (! item || ! gimp_item_is_attached (item)) continue;
      gimp_matrix3_identity (&change);
      if (transform)
        {
          gimp_matrix3_translate (&change, f.x, f.y);
          gimp_matrix3_mult (transform, &change);
          gimp_matrix3_translate (&change, -gimp_item_get_offset_x (item), -gimp_item_get_offset_y (item));
        }
      else if (interp)
        gimp_matrix3_scale (&change, (gdouble) gimp_item_get_width (item) / f.width,
                            (gdouble) gimp_item_get_height (item) / f.height);
      else
        gimp_matrix3_translate (&change, f.x - crop_x - gimp_item_get_offset_x (item),
                                f.y - crop_y - gimp_item_get_offset_y (item));
      transform_source_placement (item, &change, interp);
      if (transform || ! interp)
        transform_filter_mask (item, f.width, f.height, &change,
                               transform ? GIMP_INTERPOLATION_CUBIC : GIMP_INTERPOLATION_NONE);
    }
}

static void
crop_canvas (Document *doc, gint x, gint y, gint w, gint h, gboolean trim)
{
  GimpImage *image = doc->image;
  g_autoptr (GArray) sources = trim ? source_frames (image) : NULL;
  CanvasEdit edit = begin_canvas_edit (doc, GIMP_UNDO_GROUP_IMAGE_CROP, w, h,
                                        GIMP_INTERPOLATION_NONE, 1, 0, 0, 1, -x, -y);
  if (sources && sources->len && ! edit.grouped)
    edit.grouped = gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_CROP, NULL);
  gimp_image_crop (image, gimp_get_user_context (image->gimp), GIMP_FILL_TRANSPARENT,
                   x, y, w, h, trim);
  if (sources) update_source_frames (image, sources, x, y, NULL, NULL);
  end_canvas_edit (image, edit);
}

/* A full-canvas crop can still discard pixels outside the canvas. Match
 * the top-level layer eligibility checks in gimp_image_crop(). */
static gboolean
has_trimmable_layers (GimpImage *image)
{
  GList *it;

  for (it = gimp_image_get_layer_iter (image); it; it = it->next)
    {
      GimpItem *item = it->data;
      gint      x, y;

      if (has_live_source (item) ||
          gimp_item_is_content_locked (item, NULL))
        continue;
      gimp_item_get_offset (item, &x, &y);
      if (x < 0 || y < 0 ||
          (gint64) x + gimp_item_get_width (item) > gimp_image_get_width (image) ||
          (gint64) y + gimp_item_get_height (item) > gimp_image_get_height (image))
        return TRUE;
    }
  return FALSE;
}

static gboolean
crop_image (Request *r)
{
  JsonObject *args = r->args;
  GimpImage  *image = r->doc->image;
  gint64      x, y, w, h;
  gboolean    trim = FALSE;

  if (! get_int (args, "x", &x) || x < 0 || x >= gimp_image_get_width (image))
    return invalid (r, "x");
  if (! get_int (args, "y", &y) || y < 0 || y >= gimp_image_get_height (image))
    return invalid (r, "y");
  if (! get_int (args, "width", &w) || w < 1 || w > gimp_image_get_width (image) - x)
    return invalid (r, "width");
  if (! get_int (args, "height", &h) || h < 1 || h > gimp_image_get_height (image) - y)
    return invalid (r, "height");
  if (json_object_has_member (args, "deletePixels") && ! get_bool (args, "deletePixels", &trim))
    return invalid (r, "deletePixels");

  if (w == gimp_image_get_width (image) && h == gimp_image_get_height (image) &&
      (! trim || ! has_trimmable_layers (image)))
    return TRUE;
  if (trim && w * h > MAX_BINARY - 8)
    {
      g_autoptr (GList) all = gimp_image_get_layer_list (image);

      for (GList *it = all; it; it = it->next)
        {
          GimpItem *item = it->data;
          gint ox, oy, width = gimp_item_get_width (item), height = gimp_item_get_height (item);
          gint clipped_w, clipped_h;

          if (has_live_source (item) || gimp_item_is_content_locked (item, NULL)) continue;
          gimp_item_get_offset (item, &ox, &oy);
          clipped_w = MAX (0, MIN (ox + width, x + w) - MAX (ox, x));
          clipped_h = MAX (0, MIN (oy + height, y + h) - MAX (oy, y));
          if ((clipped_w != width || clipped_h != height) &&
              ! filter_mask_fits (r, item, clipped_w, clipped_h)) return FALSE;
        }
    }
  crop_canvas (r->doc, x, y, w, h, trim);
  r->doc->revision++;
  return TRUE;
}

static gboolean
read_resolution (Request  *r,
                 gdouble  *x,
                 gdouble  *y,
                 gboolean *changed)
{
  gdouble old_x, old_y;

  if (! get_number (r->args, "resolutionX", x) || ! isfinite (*x) || *x < 1.0 || *x > 2400.0)
    return invalid (r, "resolutionX");
  if (! get_number (r->args, "resolutionY", y) || ! isfinite (*y) || *y < 1.0 || *y > 2400.0)
    return invalid (r, "resolutionY");
  gimp_image_get_resolution (r->doc->image, &old_x, &old_y);
  /* Match gimp_image_set_resolution's threshold before creating history. */
  *changed = fabs (*x - old_x) >= 1e-5 || fabs (*y - old_y) >= 1e-5;
  return TRUE;
}

static gboolean
resize_canvas (Request *r)
{
  JsonObject *args = r->args;
  GimpImage  *image = r->doc->image;
  gint64      w, h;
  gint        x, y;
  gdouble     xres = 0, yres = 0;
  gboolean    resize, change_ppi = FALSE;

  if (! get_int (args, "width", &w) || w < 1 || w > 32768)
    return invalid (r, "width");
  if (! get_int (args, "height", &h) || h < 1 || h > 32768)
    return invalid (r, "height");
  x = (w - gimp_image_get_width (image)) / 2;
  y = (h - gimp_image_get_height (image)) / 2;
  if (! optional_offset (args, "offsetX", &x))
    return invalid (r, "offsetX");
  if (! optional_offset (args, "offsetY", &y))
    return invalid (r, "offsetY");
  if ((json_object_has_member (args, "resolutionX") || json_object_has_member (args, "resolutionY")) &&
      ! read_resolution (r, &xres, &yres, &change_ppi))
    return FALSE;
  resize = x || y || w != gimp_image_get_width (image) || h != gimp_image_get_height (image);
  if (! resize && ! change_ppi) return TRUE;

  if (resize)
    {
      CanvasEdit edit = begin_canvas_edit (r->doc, GIMP_UNDO_GROUP_IMAGE_RESIZE, w, h,
                                            GIMP_INTERPOLATION_NONE, 1, 0, 0, 1, x, y);
      if (change_ppi && ! edit.grouped)
        edit.grouped = gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_RESIZE, "Canvas Size");
      gimp_image_resize (image, gimp_get_user_context (image->gimp), w, h, x, y, NULL);
      if (change_ppi) gimp_image_set_resolution (image, xres, yres);
      end_canvas_edit (image, edit);
    }
  else
    gimp_image_set_resolution (image, xres, yres);
  r->doc->revision++;
  return TRUE;
}

static GimpColorProfile *
load_preset_color_profile (const gchar  *preset,
                           const gchar  *icc_path,
                           GError      **error)
{
  static const struct
  {
    const gchar *name;
    const gchar *filename;
  } profiles[] = {
    { "adobe-rgb",    "AdobeRGB1998.icc" },
    { "display-p3",   "Display P3.icc" },
    { "dci-p3",       "DCI(P3) RGB.icc" },
    { "prophoto-rgb", "ROMM RGB.icc" },
    { "rec2020",      "ITU-2020.icc" },
    { "acescg",       "ACESCG Linear.icc" },
    { "cmyk",         "Generic CMYK Profile.icc" }
  };
  static const gchar * const roots[] = {
    "/System/Library/ColorSync/Profiles", "/Library/ColorSync/Profiles"
  };

  if (icc_path && *icc_path)
    {
      g_autoptr (GFile) file = g_file_new_for_path (icc_path);
      return gimp_color_profile_new_from_file (file, error);
    }
  if (! preset || str_eq (preset, "srgb"))
    return gimp_color_profile_new_rgb_srgb ();
  if (str_eq (preset, "linear-srgb"))
    return gimp_color_profile_new_rgb_srgb_linear ();
  if (str_eq (preset, "gray-srgb"))
    return gimp_color_profile_new_d65_gray_srgb_trc ();

  for (guint i = 0; i < G_N_ELEMENTS (profiles); i++)
    if (str_eq (preset, profiles[i].name))
      {
        for (guint j = 0; j < G_N_ELEMENTS (roots); j++)
          {
            g_autofree gchar *path = g_build_filename (roots[j], profiles[i].filename, NULL);

            if (g_file_test (path, G_FILE_TEST_IS_REGULAR))
              {
                g_autoptr (GFile) file = g_file_new_for_path (path);
                return gimp_color_profile_new_from_file (file, error);
              }
          }
        if (str_eq (preset, "adobe-rgb"))
          return gimp_color_profile_new_rgb_adobe ();

        g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                     "Cannot find %s. Install the profile or select an ICC file.", profiles[i].filename);
        break;
      }
  return NULL;
}

static gboolean
convert_base_type (GimpImage          *image,
                   GimpImageBaseType   type,
                   GError            **error)
{
  /* An indexed image may already have an RGB profile. Without a
   * destination space, conversion expands the indices to sRGB bytes
   * but keeps the old profile, changing the result on XCF reopen. */
  GimpColorProfile *profile = (gimp_image_get_base_type (image) == GIMP_INDEXED && type == GIMP_RGB)
                              ? gimp_image_get_color_profile (image) : NULL;

  return gimp_image_convert_type (image, type, profile, NULL, error);
}

G_DEFINE_AUTOPTR_CLEANUP_FUNC (GimpPalette, g_object_unref)
G_DEFINE_AUTOPTR_CLEANUP_FUNC (GimpImage, g_object_unref)

static gboolean
set_preview_png (Request     *r,
                 const gchar *key,
                 GdkPixbuf   *pixels)
{
  g_autofree gchar *png = NULL;
  g_autofree gchar *encoded = NULL;
  gsize             size;
  GError           *error = NULL;

  if (! gdk_pixbuf_save_to_buffer (pixels, &png, &size, "png", &error, "compression", "2", NULL))
    return native_error (r, error, "preview");
  encoded = g_base64_encode ((const guchar *) png, size);
  json_object_set_string_member (r->data, key, encoded);
  return TRUE;
}

/* Preview a bounded, merged sRGB sample. Never change the source image, its
 * colormap or its undo stack while exploring indexed conversion settings. */
static GimpImage *
indexed_preview_image (Request   *r,
                       GdkPixbuf *pixels,
                       gdouble    scale)
{
  gint          width = gdk_pixbuf_get_width (pixels);
  gint          height = gdk_pixbuf_get_height (pixels);
  gint          stride = gdk_pixbuf_get_rowstride (pixels);
  guchar       *rgba = gdk_pixbuf_get_pixels (pixels);
  GimpImage    *sample;
  GimpLayer    *layer;

  gimp_next_projection_read_rgba8_scaled (r->doc->image, GEGL_RECTANGLE (0, 0, width, height),
                                          scale, rgba, stride);
  if (! set_preview_png (r, "original", pixels))
    return NULL;
  sample = gimp_next_create_image (r->worker->session, width, height, GIMP_PRECISION_U8_NON_LINEAR,
                                   72, 72, "transparent");
  if (! sample)
    {
      fail (r, "FAILED", "Cannot create indexed preview", "preview");
      return NULL;
    }
  gimp_image_undo_disable (sample);
  layer = gimp_image_get_selected_layers (sample)->data;
  gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)), NULL, 0,
                   babl_format ("R'G'B'A u8"), rgba, stride);
  return sample;
}

/* GIMP 3.2.8 cannot install an empty colormap. Stop at the first pixel
 * that survives the converter's alpha threshold (the worker always uses
 * the stock dither matrix). Editable text bypasses its index-use counters. */
static gboolean
indexed_has_color (GimpImage *image,
                   gboolean   dither_alpha,
                   gboolean   dither_text,
                   gboolean  *remove_unused)
{
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);

  if (! dither_text && *remove_unused)
    for (GList *l = layers; l; l = l->next)
      if (gimp_item_is_text_layer (l->data))
        {
          *remove_unused = FALSE;
          break;
        }

  for (GList *l = layers; l; l = l->next)
    {
      GimpDrawable       *drawable = GIMP_DRAWABLE (l->data);
      GeglBufferIterator *iter;
      gint                x, y, bpp;

      if (! gimp_drawable_has_alpha (drawable))
        return TRUE;
      gimp_item_get_offset (GIMP_ITEM (drawable), &x, &y);
      bpp = babl_format_get_bytes_per_pixel (gimp_drawable_get_format (drawable));
      iter = gegl_buffer_iterator_new (gimp_drawable_get_buffer (drawable), NULL, 0, NULL,
                                       GEGL_ACCESS_READ, GEGL_ABYSS_NONE, 1);
      while (gegl_buffer_iterator_next (iter))
        {
          GeglRectangle roi = iter->items[0].roi;
          const guchar *data = iter->items[0].data;

          for (gint row = 0; row < roi.height; row++)
            for (gint col = 0; col < roi.width; col++, data += bpp)
              if (data[bpp - 1] >= (dither_alpha ? DM_ORIGINAL[(x + roi.x + col) & DM_WIDTHMASK]
                                                              [(y + roi.y + row) & DM_HEIGHTMASK] : 128))
                {
                  gegl_buffer_iterator_stop (iter);
                  return TRUE;
                }
        }
    }
  return FALSE;
}

static gboolean
indexed_cmd (Request *r)
{
  GimpImage              *image = r->doc->image;
  JsonObject             *args = r->args;
  const gchar            *palette = optional_string (args, "palette", "adaptive");
  const gchar            *dither = optional_string (args, "dither", "fs");
  gboolean                preview = str_eq (r->command, "image.previewIndexed");
  gboolean                requantize = ! preview && gimp_image_get_base_type (image) == GIMP_INDEXED;
  gint64                  max_colors = 256;
  gboolean                alpha = FALSE, text = FALSE, remove = TRUE;
  GimpConvertPaletteType  palette_type;
  GimpConvertDitherType   dither_type;
  g_autoptr (GimpPalette) custom = NULL;
  g_autoptr (GimpImage)   sample = NULL;
  g_autoptr (GdkPixbuf)   pixels = NULL;
  gboolean                converted;
  GError                 *error = NULL;

  if (json_object_has_member (args, "maxColors") &&
      (! get_int (args, "maxColors", &max_colors) || max_colors < 2 || max_colors > 256))
    return invalid (r, "maxColors");
  if (json_object_has_member (args, "ditherAlpha") && ! get_bool (args, "ditherAlpha", &alpha))
    return invalid (r, "ditherAlpha");
  if (json_object_has_member (args, "ditherText") && ! get_bool (args, "ditherText", &text))
    return invalid (r, "ditherText");
  if (json_object_has_member (args, "removeUnused") && ! get_bool (args, "removeUnused", &remove))
    return invalid (r, "removeUnused");

  if (str_eq (dither, "none"))
    dither_type = GIMP_CONVERT_DITHER_NONE;
  else if (str_eq (dither, "fs"))
    dither_type = GIMP_CONVERT_DITHER_FS;
  else if (str_eq (dither, "fs-low-bleed"))
    dither_type = GIMP_CONVERT_DITHER_FS_LOWBLEED;
  else if (str_eq (dither, "pattern"))
    dither_type = GIMP_CONVERT_DITHER_FIXED;
  else
    return invalid (r, "dither");

  if (str_eq (palette, "adaptive"))
    palette_type = GIMP_CONVERT_PALETTE_GENERATE;
  else if (str_eq (palette, "web"))
    palette_type = GIMP_CONVERT_PALETTE_WEB;
  else if (str_eq (palette, "mono"))
    palette_type = GIMP_CONVERT_PALETTE_MONO;
  else if (str_eq (palette, "custom"))
    {
      JsonNode  *node = json_object_get_member (args, "colors");
      JsonArray *colors = node && JSON_NODE_HOLDS_ARRAY (node) ? json_node_get_array (node) : NULL;
      guint      count = colors ? json_array_get_length (colors) : 0;

      if (count < 2 || count > 256)
        return invalid (r, "colors");
      palette_type = GIMP_CONVERT_PALETTE_CUSTOM;
      custom = GIMP_PALETTE (gimp_palette_new (gimp_get_user_context (image->gimp), "Indexed colors"));
      for (guint i = 0; i < count; i++)
        {
          const gchar *hex = array_string (colors, i);
          GeglColor *color;

          if (! valid_hex (hex))
            return invalid (r, "colors");
          color = gegl_color_new (hex);
          gimp_palette_add_entry (custom, -1, hex, color);
          g_object_unref (color);
        }
    }
  else
    return invalid (r, "palette");

  if (! gimp_babl_is_valid (GIMP_INDEXED, gimp_image_get_precision (image)))
    return fail (r, "INVALID_ARGUMENT", "Convert to 8-bit non-linear precision before indexing", "mode");
  if (! gimp_item_stack_is_flat (GIMP_ITEM_STACK (gimp_image_get_layers (image))))
    return fail (r, "INVALID_ARGUMENT", "Ungroup layers before converting to indexed color", "mode");
  /* Legacy requests that only specify a ceiling are idempotent. Explicit
   * palette choices must remap even when the old table fits that ceiling. */
  if (requantize && ! json_object_has_member (args, "palette") &&
      ! json_object_has_member (args, "dither") && ! alpha && ! text &&
      gimp_palette_get_n_colors (gimp_image_get_colormap_palette (image)) <= max_colors)
    return TRUE;

  if (preview)
    {
      gint width = gimp_image_get_width (image);
      gint height = gimp_image_get_height (image);
      gdouble scale = MIN (1.0, 480.0 / MAX (width, height));

      pixels = gdk_pixbuf_new (GDK_COLORSPACE_RGB, TRUE, 8,
                               MAX (1, round (scale * width)), MAX (1, round (scale * height)));
      sample = indexed_preview_image (r, pixels, scale);
      if (! sample)
        return FALSE;
      image = sample;
    }
  if (requantize)
    {
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_CONVERT, "Change indexed palette");
      if (! convert_base_type (image, GIMP_RGB, &error))
        {
          gimp_image_undo_group_end (image);
          return native_error (r, error, "mode");
        }
    }
  if ((palette_type == GIMP_CONVERT_PALETTE_GENERATE || remove) &&
      ! indexed_has_color (image, alpha, text, &remove))
    {
      if (palette_type == GIMP_CONVERT_PALETTE_GENERATE)
        palette_type = GIMP_CONVERT_PALETTE_MONO;
      remove = FALSE;
    }
  converted = gimp_image_convert_indexed (image, palette_type, (gint) max_colors, remove,
                                           dither_type, alpha, text, custom, NULL, &error);
  if (requantize)
    {
      gimp_image_undo_group_end (image);
      if (! converted)
        replay_history_step (image, FALSE);
    }
  if (! converted)
    return native_error (r, error, "mode");
  if (preview)
    {
      gimp_next_projection_read_rgba8 (image, GEGL_RECTANGLE (0, 0, gimp_image_get_width (image),
                                                               gimp_image_get_height (image)),
                                        gdk_pixbuf_get_pixels (pixels), gdk_pixbuf_get_rowstride (pixels));
      json_object_set_array_member (r->data, "colors", indexed_colors (image));
      return set_preview_png (r, "indexed", pixels);
    }
  r->doc->revision++;
  return TRUE;
}

#include "gimp_next_indexed_export.inc"

static gboolean
convert_mode_cmd (Request *r)
{
  GimpImage         *image = r->doc->image;
  const gchar       *mode = get_string (r->args, "mode");
  GimpImageBaseType  target_type;
  GError            *error = NULL;

  if (! mode)
    return invalid (r, "mode");
  if (str_eq (mode, "cmyk-proof"))
    {
      g_autoptr (GimpColorProfile) cmyk = load_preset_color_profile ("cmyk", NULL, &error);
      GimpUndo     *previous = gimp_undo_stack_peek (gimp_image_get_undo_stack (image));
      ProofSettings settings = proof_settings (image);
      if (! cmyk)
        return error ? native_error (r, error, "mode") : invalid (r, "mode");
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_CONVERT, "Enable CMYK proof");
      if (gimp_image_get_base_type (image) != GIMP_RGB)
        {
          if (! convert_base_type (image, GIMP_RGB, &error))
            {
              gimp_image_undo_group_end (image);
              return native_error (r, error, "mode");
            }
        }
      gimp_image_set_simulation_profile (image, cmyk);
      gimp_image_set_simulation_intent (image, GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC);
      gimp_image_set_simulation_bpc (image, TRUE);
      gimp_image_undo_group_end (image);
      remember_proof_settings (image, previous, settings);
      r->doc->revision++;
      return TRUE;
    }
  if (str_eq (mode, "indexed"))
    return indexed_cmd (r);
  if (str_eq (mode, "rgb"))
    target_type = GIMP_RGB;
  else if (str_eq (mode, "grayscale"))
    target_type = GIMP_GRAY;
  else
    return invalid (r, "mode");

  if (gimp_image_get_base_type (image) != target_type)
    {
      if (! convert_base_type (image, target_type, &error))
        return native_error (r, error, "mode");
      r->doc->revision++;
    }
  return TRUE;
}

static gboolean
convert_precision_cmd (Request *r)
{
  GimpImage     *image = r->doc->image;
  const gchar   *prec = get_string (r->args, "precision");
  GimpPrecision  target;

  if (! prec)
    return invalid (r, "precision");
  if (str_eq (prec, "u8"))
    target = GIMP_PRECISION_U8_NON_LINEAR;
  else if (str_eq (prec, "u16"))
    target = GIMP_PRECISION_U16_NON_LINEAR;
  else if (str_eq (prec, "u16-linear"))
    target = GIMP_PRECISION_U16_LINEAR;
  else if (str_eq (prec, "f16"))
    target = GIMP_PRECISION_HALF_LINEAR;
  else if (str_eq (prec, "u32"))
    target = GIMP_PRECISION_U32_LINEAR;
  else if (str_eq (prec, "f32"))
    target = GIMP_PRECISION_FLOAT_LINEAR;
  else if (str_eq (prec, "f32-non-linear"))
    target = GIMP_PRECISION_FLOAT_NON_LINEAR;
  else
    return invalid (r, "precision");

  if (! gimp_babl_is_valid (gimp_image_get_base_type (image), target))
    return fail (r, "INVALID_ARGUMENT", "Convert indexed color to RGB or grayscale before increasing precision",
                 "precision");
  if (gimp_image_get_precision (image) != target)
    {
      gboolean convert_previous = can_reselect (r->doc);

      if (convert_previous)
        gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_CONVERT, NULL);
      gimp_image_convert_precision (image, target,
                                    GEGL_DITHER_NONE, GEGL_DITHER_NONE, GEGL_DITHER_NONE,
                                    NULL);
      if (convert_previous)
        {
          GimpDrawable *previous = GIMP_DRAWABLE (r->doc->last_selection);
          GeglBuffer *input = gimp_drawable_get_buffer (previous);
          g_autoptr (GeglBuffer) converted = gegl_buffer_new (gegl_buffer_get_extent (input),
                                                             gimp_image_get_mask_format (image));

          push_reselect_undo (r->doc);
          gimp_gegl_buffer_copy (input, NULL, GEGL_ABYSS_NONE, converted, NULL);
          gimp_drawable_set_buffer (previous, FALSE, NULL, converted);
          gimp_image_undo_group_end (image);
        }
      r->doc->revision++;
    }
  return TRUE;
}

/* Native palette restriction converts the entries even on Assign.
 * Keep the before/after bytes with the corresponding native undo group:
 * its profile and layer formats must change before the palette does. */
static gboolean
change_indexed_profile (GimpImage                *image,
                        GimpColorProfile         *dest,
                        gboolean                  convert,
                        GimpColorRenderingIntent  intent,
                        gboolean                  bpc,
                        GError                  **error)
{
  GimpColorProfile *src = gimp_image_get_color_profile (image);
  GimpUndoStack    *stack = gimp_image_get_undo_stack (image);
  GimpUndo         *previous = gimp_undo_stack_peek (stack);
  GimpUndo         *entry;
  g_autofree ProfilePalette *palette = g_new0 (ProfilePalette, 1);
  g_autofree guchar *colors = NULL;

  if (! gimp_image_validate_color_profile (image, dest, NULL, error))
    return FALSE;
  if (! src)
    src = gimp_image_get_builtin_color_profile (image);
  if (gimp_color_profile_is_equal (src, dest))
    return TRUE;
  colors = _gimp_image_get_colormap (image, &palette->count);
  if (! colors || palette->count < 1 || palette->count > 256)
    return FALSE;
  memcpy (palette->before, colors, palette->count * 3);
  if (convert)
    {
      const Babl         *format = babl_format ("R'G'B' u8");
      GimpColorTransform *transform = gimp_color_transform_new (
        src, format, dest, format, intent,
        bpc ? GIMP_COLOR_TRANSFORM_FLAGS_BLACK_POINT_COMPENSATION : 0);

      if (! transform)
        return FALSE;
      gimp_color_transform_process_pixels (transform, format, colors, format, palette->after, palette->count);
      g_object_unref (transform);
    }
  else
    memcpy (palette->after, colors, palette->count * 3);

  if (! gimp_image_assign_color_profile (image, dest, NULL, error))
    return FALSE;
  gimp_next_restore_colormap (image, palette->after, palette->count);
  entry = gimp_undo_stack_peek (stack);
  if (entry && entry != previous)
    g_object_set_data_full (G_OBJECT (entry), "nc-profile-palette", g_steal_pointer (&palette), g_free);
  return TRUE;
}

static gboolean
color_profile_cmd (Request *r)
{
  GimpImage                *image = r->doc->image;
  const gchar              *action = optional_string (r->args, "action", "info");
  const gchar              *preset = get_string (r->args, "preset");
  const gchar              *icc_path = get_string (r->args, "iccPath");
  const gchar              *intent_s = optional_string (r->args, "intent", "relative");
  gboolean                  bpc = TRUE;
  GimpColorRenderingIntent  intent = GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC;
  GError                   *error = NULL;

  if (json_object_has_member (r->args, "bpc") && ! get_bool (r->args, "bpc", &bpc))
    return invalid (r, "bpc");
  if (str_eq (intent_s, "perceptual"))
    intent = GIMP_COLOR_RENDERING_INTENT_PERCEPTUAL;
  else if (str_eq (intent_s, "relative"))
    intent = GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC;
  else if (str_eq (intent_s, "saturation"))
    intent = GIMP_COLOR_RENDERING_INTENT_SATURATION;
  else if (str_eq (intent_s, "absolute"))
    intent = GIMP_COLOR_RENDERING_INTENT_ABSOLUTE_COLORIMETRIC;
  else
    return invalid (r, "intent");

  if (str_eq (action, "convert") || str_eq (action, "assign"))
    {
      g_autoptr (GimpColorProfile) dest = load_preset_color_profile (preset, icc_path, &error);

      if (! dest)
        return error ? native_error (r, error, "preset") : invalid (r, "preset");
      if (gimp_image_get_base_type (image) == GIMP_INDEXED)
        {
          if (! change_indexed_profile (image, dest, str_eq (action, "convert"), intent, bpc, &error))
            return native_error (r, error, "preset");
        }
      else if (str_eq (action, "convert"))
        {
          if (! gimp_image_convert_color_profile (image, dest, intent, bpc, NULL, &error))
            return native_error (r, error, "preset");
        }
      else
        {
          if (! gimp_image_assign_color_profile (image, dest, NULL, &error))
            return native_error (r, error, "preset");
        }
      r->doc->revision++;
    }
  else if (str_eq (action, "softProof"))
    {
      GimpUndo     *previous = gimp_undo_stack_peek (gimp_image_get_undo_stack (image));
      ProofSettings settings = proof_settings (image);

      if (preset && str_eq (preset, "none"))
        {
          gimp_image_set_simulation_profile (image, NULL);
        }
      else
        {
          g_autoptr (GimpColorProfile) sim = load_preset_color_profile (preset, icc_path, &error);
          if (! sim)
            return error ? native_error (r, error, "preset") : invalid (r, "preset");
          /* The native parasite handler treats a built-in proof profile
           * as a request to detach the working profile. Use an equivalent
           * generated ICC for built-in sRGB and gray curves so proofing
           * never removes the user's profile, including on XCF reload. */
          if (gimp_color_profile_is_rgb (sim) || gimp_color_profile_is_gray (sim))
            {
              GimpImageBaseType type = gimp_color_profile_is_gray (sim) ? GIMP_GRAY : GIMP_RGB;
              gboolean          linear = gimp_color_profile_is_linear (sim);
              GimpTRCType       trc = linear ? GIMP_TRC_LINEAR : GIMP_TRC_NON_LINEAR;

              if (gimp_color_profile_is_equal (sim, gimp_babl_get_builtin_color_profile (type, trc)))
                {
                  GimpColorProfile *copy = linear ? gimp_color_profile_new_linear_from_color_profile (sim) :
                                                   gimp_color_profile_new_srgb_trc_from_color_profile (sim);
                  if (! copy)
                    return invalid (r, "preset");
                  g_object_unref (sim);
                  sim = copy;
                }
            }
          if (! gimp_image_set_simulation_profile (image, sim))
            return invalid (r, "preset");
          gimp_image_set_simulation_intent (image, intent);
          gimp_image_set_simulation_bpc (image, bpc);
        }
      remember_proof_settings (image, previous, settings);
      r->doc->revision++;
    }
  else if (! str_eq (action, "info"))
    return invalid (r, "action");

  {
    GimpColorProfile *cur = gimp_image_get_color_profile (image);
    GimpColorProfile *sim = gimp_image_get_simulation_profile (image);
    const gchar      *label;
    const gchar      *summary;

    if (! cur)
      cur = gimp_image_get_builtin_color_profile (image);
    label = cur ? gimp_color_profile_get_label (cur) : "Built-in sRGB";
    summary = cur ? gimp_color_profile_get_summary (cur) : "";
    json_object_set_string_member (r->data, "profileLabel", label ? label : "Built-in sRGB");
    json_object_set_string_member (r->data, "profileSummary", summary ? summary : "");
    json_object_set_boolean_member (r->data, "isLinear", cur ? gimp_color_profile_is_linear (cur) : FALSE);
    json_object_set_string_member (r->data, "simulationLabel",
                                   sim && gimp_color_profile_get_label (sim)
                                     ? gimp_color_profile_get_label (sim)
                                     : "");
  }
  return TRUE;
}

static const Babl *
raw_rgba_format (gint64 depth)
{
  return babl_format (depth == 32 ? "R'G'B'A float" :
                      depth == 16 ? "R'G'B'A u16" : "R'G'B'A u8");
}

static gboolean
export_layer_png_cmd (Request   *r,
                      GimpLayer *layer)
{
  const gchar *path = get_string (r->args, "path");
  gboolean     raw = FALSE;
  gboolean     want_mask = FALSE;
  gboolean     want_selection = FALSE;
  gboolean     as_rgba = FALSE;
  gboolean     psd = FALSE;
  gboolean     preserve = FALSE;
  gint64       bit_depth = 8;
  gint         ox = 0, oy = 0, w, h;
  GimpLayerMask *mask;
  GeglBuffer   *buffer;
  const Babl   *raw_format = NULL;
  g_autoptr (GeglBuffer) converted = NULL;
  GError      *error = NULL;

  if (! path || ! g_path_is_absolute (path))
    return invalid (r, "path");
  if (json_object_has_member (r->args, "psd") && ! get_bool (r->args, "psd", &psd))
    return invalid (r, "psd");
  if (json_object_has_member (r->args, "raw") && ! get_bool (r->args, "raw", &raw))
    return invalid (r, "raw");
  if (json_object_has_member (r->args, "preserveDepth") &&
      ! get_bool (r->args, "preserveDepth", &preserve))
    return invalid (r, "preserveDepth");
  if (preserve && gimp_image_get_component_type (r->doc->image) != GIMP_COMPONENT_TYPE_U8)
    bit_depth = raw ? 32 : 16;
  if (json_object_has_member (r->args, "mask") && ! get_bool (r->args, "mask", &want_mask))
    return invalid (r, "mask");
  if (json_object_has_member (r->args, "selection") &&
      (! get_bool (r->args, "selection", &want_selection) ||
       (want_selection && (! raw || want_mask || preserve))))
    return invalid (r, "selection");
  if (json_object_has_member (r->args, "asRgba") && ! get_bool (r->args, "asRgba", &as_rgba))
    return invalid (r, "asRgba");
  if (json_object_has_member (r->args, "bitDepth") &&
      (! get_int (r->args, "bitDepth", &bit_depth) || (bit_depth != 8 && bit_depth != 16 && ! (raw && bit_depth == 32))))
    return invalid (r, "bitDepth");


  json_object_set_int_member (r->data, "revision", r->doc->revision);
  json_object_set_int_member (r->data, "bitDepth", bit_depth);
  json_object_set_boolean_member (r->data, "linear",
                                  gimp_babl_trc (gimp_image_get_precision (r->doc->image)) == GIMP_TRC_LINEAR);
  json_object_set_int_member (r->data, "canvasWidth", gimp_image_get_width (r->doc->image));
  json_object_set_int_member (r->data, "canvasHeight", gimp_image_get_height (r->doc->image));
  mask = want_mask ? gimp_layer_get_mask (layer) : NULL;
  if (want_mask && ! mask)
    return fail (r, "INVALID_TARGET", "Layer does not have a mask", "layerId");
  buffer = gimp_drawable_get_buffer (mask ? GIMP_DRAWABLE (mask) : GIMP_DRAWABLE (layer));
  w = gegl_buffer_get_width (buffer);
  h = gegl_buffer_get_height (buffer);
  if (w < 1 || h < 1)
    return fail (r, "FAILED", "Layer or mask has zero size", "layerId");

  if (want_selection)
    {
      GimpChannel *selection = gimp_image_get_mask (r->doc->image);
      if (bit_depth != 8 || as_rgba)
        return invalid (r, "selection");
      if (gimp_channel_is_empty (selection))
        return fail (r, "INVALID_TARGET", "Make a selection first", "selection");
      /* Match the layer, including negative offsets and off-canvas areas. */
      gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
      raw_format = babl_format ("Y u8");
      converted = gegl_buffer_new (GEGL_RECTANGLE (0, 0, w, h), raw_format);
      gegl_buffer_copy (gimp_drawable_get_buffer (GIMP_DRAWABLE (selection)),
                        GEGL_RECTANGLE (ox, oy, w, h), GEGL_ABYSS_NONE,
                        converted, GEGL_RECTANGLE (0, 0, w, h));
      buffer = converted;
    }
  else if (raw)
    {
      raw_format = (mask && ! as_rgba)
                     ? babl_format (bit_depth == 32 ? "Y float" :
                                    bit_depth == 16 ? "Y u16" : "Y u8")
                     : psd ? psd_rgba_format (r->doc->image, bit_depth)
                           : raw_rgba_format (bit_depth);
    }
  else if (mask)
    {
      /* Store linear mask values as PNG samples. Applying the display
       * transfer curve here would brighten partial masks on reimport. */
      converted = gegl_buffer_new (gegl_buffer_get_extent (buffer),
                                   babl_format (bit_depth == 16 ? "Y u16" : "Y u8"));
      gegl_buffer_copy (buffer, NULL, GEGL_ABYSS_NONE, converted, NULL);
      gegl_buffer_set_format (converted, babl_format (bit_depth == 16 ? "Y' u16" : "Y' u8"));
      buffer = converted;
    }
  else if (bit_depth == 8 && gegl_buffer_get_format (buffer) != babl_format ("R'G'B'A u8"))
    {
      /* Eight-bit callers expect sRGB RGBA even for opaque or deep layers. */
      converted = gegl_buffer_new (gegl_buffer_get_extent (buffer), babl_format ("R'G'B'A u8"));
      gegl_buffer_copy (buffer, NULL, GEGL_ABYSS_NONE, converted, NULL);
      buffer = converted;
    }

  if (! gimp_next_save_layer_pixels (r->doc->image, buffer, path, bit_depth, raw_format, &error))
    return native_error (r, error, "path");

  gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
  set_rect (r->data, ox, oy, w, h);
  if (mask)
    json_object_set_boolean_member (r->data, "disabled", ! gimp_layer_get_apply_mask (layer));
  json_object_set_string_member (r->data, "path", path);
  return TRUE;
}

static gboolean
parse_hex_rgb_u8 (const gchar *hex,
                  guchar      *r_out,
                  guchar      *g_out,
                  guchar      *b_out)
{
  guint rv = 0, gv = 0, bv = 0;

  if (! valid_hex (hex))
    return FALSE;
  if (sscanf (hex + 1, "%02x%02x%02x", &rv, &gv, &bv) != 3)
    return FALSE;
  *r_out = (guchar) rv;
  *g_out = (guchar) gv;
  *b_out = (guchar) bv;
  return TRUE;
}

/* Fast O(W*H) 3-pass separable box blur on a single float plane (radius independent). */
void
blur_plane_f32 (const gfloat *src,
                gfloat       *dst,
                gint          w,
                gint          h,
                gint          radius)
{
  gfloat *tmp;
  gfloat *cur_in;
  gfloat *cur_out;
  gint    pass, x, y;
  gsize   n = (gsize) w * (gsize) h;

  if (radius <= 0 || w <= 1 || h <= 1)
    {
      memcpy (dst, src, n * sizeof (gfloat));
      return;
    }
  tmp = g_malloc (n * sizeof (gfloat));
  cur_in = g_memdup2 (src, n * sizeof (gfloat));
  cur_out = dst;

  for (pass = 0; pass < 3; pass++)
    {
      gint    r = MAX (1, (gint) round (radius * 0.58));
      gdouble inv = 1.0 / (gdouble) (2 * r + 1);

      /* Horizontal */
      for (y = 0; y < h; y++)
        {
          const gfloat *row = cur_in + (gsize) y * w;
          gfloat       *out = tmp + (gsize) y * w;
          gdouble       acc = 0.0;

          for (x = -r; x <= r; x++)
            acc += row[CLAMP (x, 0, w - 1)];
          for (x = 0; x < w; x++)
            {
              out[x] = (gfloat) (acc * inv);
              acc += row[CLAMP (x + r + 1, 0, w - 1)] - row[CLAMP (x - r, 0, w - 1)];
            }
        }
      /* Vertical */
      for (x = 0; x < w; x++)
        {
          gdouble acc = 0.0;

          for (y = -r; y <= r; y++)
            acc += tmp[(gsize) CLAMP (y, 0, h - 1) * w + x];
          for (y = 0; y < h; y++)
            {
              cur_out[(gsize) y * w + x] = (gfloat) (acc * inv);
              acc += tmp[(gsize) CLAMP (y + r + 1, 0, h - 1) * w + x] -
                     tmp[(gsize) CLAMP (y - r, 0, h - 1) * w + x];
            }
        }
      if (pass < 2)
        memcpy (cur_in, cur_out, n * sizeof (gfloat));
    }

  g_free (cur_in);
  g_free (tmp);
}

#include "gimp_next_effects.inc"

static gboolean
sync_clipping_container (GimpImage     *image,
                         GimpContainer *container)
{
  gint     n = gimp_container_get_n_children (container);
  gint     i;
  gboolean changed = FALSE;

  /* Process children inside groups first so group projections are up to date before
   * any sibling layer clipped to a group reads the group's alpha.
   */
  for (i = 0; i < n; i++)
    {
      GimpObject *obj = gimp_container_get_child_by_index (container, i);
      if (GIMP_IS_GROUP_LAYER (obj))
        {
          GimpContainer *children = gimp_viewable_get_children (GIMP_VIEWABLE (obj));
          if (children && sync_clipping_container (image, children))
            changed = TRUE;
        }
    }

  for (i = 0; i < n; i++)
    {
      GimpObject         *obj = gimp_container_get_child_by_index (container, i);
      GimpLayer          *layer;
      gboolean            is_clipped;
      GimpLayer          *base = NULL;
      gint                j;

      if (! GIMP_IS_LAYER (obj))
        continue;
      layer = GIMP_LAYER (obj);
      is_clipped = (gimp_layer_get_composite_mode (layer) == GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP);

      if (is_clipped)
        {
          for (j = i + 1; j < n; j++)
            {
              GimpObject *below = gimp_container_get_child_by_index (container, j);
              if (GIMP_IS_LAYER (below) &&
                  gimp_layer_get_composite_mode (GIMP_LAYER (below)) != GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP)
                {
                  base = GIMP_LAYER (below);
                  break;
                }
            }
        }

      if (! is_clipped || ! base)
        {
          if (g_object_get_data (G_OBJECT (layer), "nc-clip-src"))
            changed = TRUE;
          nc_sync_layer (layer, NULL);
          continue;
        }

      /* Build base layer's effective alpha buffer in `layer`'s local coordinate space
       * so `layer` clips strictly to `base` even over an opaque background layer!
       */
      {
        gint          lx = 0, ly = 0, lw = 0, lh = 0;
        gint          bx = 0, by = 0, bw = 0, bh = 0;
        GeglRectangle l_rect;
        GeglBuffer   *clip_buf;

        gimp_item_get_offset (GIMP_ITEM (layer), &lx, &ly);
        lw = gimp_item_get_width (GIMP_ITEM (layer));
        lh = gimp_item_get_height (GIMP_ITEM (layer));
        if (lw <= 0 || lh <= 0)
          continue;

        l_rect.x = 0;
        l_rect.y = 0;
        l_rect.width = lw;
        l_rect.height = lh;
        clip_buf = gegl_buffer_new (&l_rect, babl_format ("Y float"));

        if (gimp_item_get_visible (GIMP_ITEM (base)))
          {
            gint x0, y0, x1, y1, ow, oh;

            if (GIMP_IS_GROUP_LAYER (base))
              gimp_pickable_flush (GIMP_PICKABLE (base));

            gimp_item_get_offset (GIMP_ITEM (base), &bx, &by);
            bw = gimp_item_get_width (GIMP_ITEM (base));
            bh = gimp_item_get_height (GIMP_ITEM (base));

            x0 = MAX (lx, bx);
            y0 = MAX (ly, by);
            x1 = MIN (lx + lw, bx + bw);
            y1 = MIN (ly + lh, by + bh);
            ow = x1 - x0;
            oh = y1 - y0;

            if (ow > 0 && oh > 0)
              {
                GeglRectangle  src_rect = { x0 - bx, y0 - by, ow, oh };
                GeglRectangle  dst_rect = { x0 - lx, y0 - ly, ow, oh };
                GimpLayerMask *bmask = gimp_layer_get_mask (base);
                gfloat         bop = (gfloat) gimp_layer_get_opacity (base);
                GeglBufferIterator *iter;
                gint           alpha = -1, mask = -1;

                /* Read alpha in tiles and store only layer-local coverage. */
                iter = gegl_buffer_iterator_new (clip_buf, &dst_rect, 0, NULL,
                                                 GEGL_ACCESS_WRITE, GEGL_ABYSS_NONE, 3);
                if (gimp_drawable_has_alpha (GIMP_DRAWABLE (base)))
                  alpha = gegl_buffer_iterator_add (iter,
                                                    gimp_drawable_get_buffer (GIMP_DRAWABLE (base)),
                                                    &src_rect, 0, babl_format ("R'G'B'A float"),
                                                    GEGL_ACCESS_READ, GEGL_ABYSS_NONE);
                if (bmask && gimp_layer_get_apply_mask (base))
                  mask = gegl_buffer_iterator_add (iter,
                                                   gimp_drawable_get_buffer (GIMP_DRAWABLE (bmask)),
                                                   &src_rect, 0, babl_format ("Y float"),
                                                   GEGL_ACCESS_READ, GEGL_ABYSS_NONE);
                while (gegl_buffer_iterator_next (iter))
                  {
                    gfloat       *dest = iter->items[0].data;
                    const gfloat *avals = alpha >= 0 ? iter->items[alpha].data : NULL;
                    const gfloat *mvals = mask >= 0 ? iter->items[mask].data : NULL;

                    for (gint p = 0; p < iter->length; p++)
                      {
                        gfloat a = avals ? avals[p * 4 + 3] * bop : bop;

                        if (mvals)
                          a *= mvals[p];
                        dest[p] = CLAMP (a, 0.0f, 1.0f);
                      }
                  }
              }
          }

        nc_sync_layer (layer, clip_buf);
        changed = TRUE;
        g_object_unref (clip_buf);
      }
    }

  return changed;
}

static void
sync_clipping_masks (GimpImage *image)
{
  GimpContainer *layers;

  if (! image)
    return;
  layers = gimp_image_get_layers (image);
  if (! layers)
    return;
  if (sync_clipping_container (image, layers))
    gimp_image_flush (image);
}

static gboolean
set_clipping_cmd (Request   *r,
                  GimpLayer *layer)
{
  gboolean clipped = FALSE;
  gboolean add_alpha;

  if (! get_bool (r->args, "clipped", &clipped))
    return invalid (r, "clipped");
  add_alpha = clipped && ! GIMP_IS_GROUP_LAYER (layer) &&
              ! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer));
  if (! add_alpha && clipped == (gimp_layer_get_composite_mode (layer) ==
                                 GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP))
    return TRUE;
  if (gimp_layer_get_mode (layer) == GIMP_LAYER_MODE_PASS_THROUGH ||
      ! gimp_layer_mode_is_composite_mode_mutable (gimp_layer_get_mode (layer)))
    return fail (r, "INVALID_TARGET", "This blend mode does not support clipping", "layerId");
  if (add_alpha)
    {
      if (gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
        return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
      gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_ITEM_PROPERTIES, "Clip layer");
      gimp_layer_add_alpha (layer);
    }
  gimp_layer_set_composite_mode (layer,
                                 clipped ? GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP
                                         : GIMP_LAYER_COMPOSITE_AUTO,
                                 TRUE);
  if (add_alpha)
    gimp_image_undo_group_end (r->doc->image);
  r->doc->revision++;
  return TRUE;
}

void
rasterize_layer_content (GimpLayer *layer)
{
  if (gimp_item_parasite_find (GIMP_ITEM (layer), SHAPE_PARASITE_NAME))
    gimp_item_parasite_detach (GIMP_ITEM (layer), SHAPE_PARASITE_NAME, TRUE);
  if (has_live_source (layer))
    gimp_rasterizable_rasterize (GIMP_RASTERIZABLE (layer), TRUE);
}

/* GdkPixbuf only exposes 8-bit samples. Inspect IHDR before choosing the
 * decoder so legacy callers can still paste non-PNG images through Pixbuf. */
static gboolean
is_deep_png (const gchar *path)
{
  g_autoptr (GFile) file = g_file_new_for_path (path);
  g_autoptr (GFileInputStream) input = g_file_read (file, NULL, NULL);
  guchar header[25];
  gsize  n;

  return input && g_input_stream_read_all (G_INPUT_STREAM (input), header, sizeof (header),
                                           &n, NULL, NULL) && n == sizeof (header) &&
         ! memcmp (header, "\211PNG\r\n\032\n\0\0\0\015IHDR", 16) && header[24] == 16;
}

static gboolean
read_raw_rgba (Request      *r,
               const gchar  *path,
               const Babl  **format,
               guchar      **pixels,
               gint         *width,
               gint         *height)
{
  gint64   depth = 8, w, h;
  gchar   *contents = NULL;
  gsize    len = 0;
  GError  *error = NULL;

  if (json_object_has_member (r->args, "bitDepth") &&
      (! get_int (r->args, "bitDepth", &depth) || (depth != 8 && depth != 16 && depth != 32)))
    return invalid (r, "bitDepth");
  if (! get_int (r->args, "width", &w) || w < 1 || w > 32768 ||
      ! get_int (r->args, "height", &h) || h < 1 || h > 32768)
    return invalid (r, "width");

  *format = raw_rgba_format (depth);
  if (json_object_has_member (r->args,"linear"))
    {
      gboolean linear;
      if (depth != 32 || ! get_bool (r->args,"linear",&linear)) return invalid (r,"linear");
      if (linear) *format = babl_format ("RGBA float");
    }
  if (! g_file_get_contents (path, &contents, &len, &error))
    return native_error (r, error, "path");
  if (len != (guint64) w * h * babl_format_get_bytes_per_pixel (*format))
    {
      g_free (contents);
      return fail (r, "INVALID_ARGUMENT", "Raw RGBA buffer length mismatch", "path");
    }
  *pixels = (guchar *) contents;
  *width = (gint) w;
  *height = (gint) h;
  return TRUE;
}

static gboolean
replace_layer_pixels_cmd (Request   *r,
                          GimpLayer *layer)
{
  const gchar  *path = get_string (r->args, "path");
  const gchar  *comp = optional_string (r->args, "component", "layer");
  gboolean      target_mask = FALSE;
  gboolean      raw = FALSE;
  gboolean      resize_canvas = FALSE;
  const Babl   *format = babl_format ("R'G'B'A u8");
  g_autoptr (GeglBuffer) decoded = NULL;
  guchar       *rgba = NULL;
  gint          w = 0, h = 0;
  gint          cur_w, cur_h;
  GError       *error = NULL;
  GimpImage    *image = r->doc->image;
  GimpLayerMask *mask = NULL;
  GimpDrawable *drawable = GIMP_DRAWABLE (layer);

  if (! path || ! g_path_is_absolute (path))
    return invalid (r, "path");
  if (g_strcmp0 (comp, "mask") == 0)
    {
      mask = gimp_layer_get_mask (layer);
      if (! mask)
        return fail (r, "INVALID_TARGET", "Layer does not have a mask", "component");
      target_mask = TRUE;
      drawable = GIMP_DRAWABLE (mask);
    }
  else if (g_strcmp0 (comp, "layer") != 0)
    return invalid (r, "component");
  if (gimp_next_target_locked (GIMP_ITEM (drawable)))
    return fail (r, "TARGET_LOCKED",
                 target_mask ? "Layer mask content is locked" : "Layer content is locked",
                 target_mask ? "component" : "layerId");
  if (json_object_has_member (r->args, "raw") && ! get_bool (r->args, "raw", &raw))
    return invalid (r, "raw");
  if (! target_mask && is_live_adjustment (layer))
    return fail (r, "INVALID_TARGET", "Rasterize the adjustment before replacing its pixels", "layerId");
  if (! target_mask && gimp_viewable_get_children (GIMP_VIEWABLE (layer)))
    return fail (r, "UNSUPPORTED_TARGET", "Cannot replace pixels on a group layer", "layerId");

  if (json_object_has_member (r->args, "resizeCanvas") &&
      ! get_bool (r->args, "resizeCanvas", &resize_canvas))
    return invalid (r, "resizeCanvas");

  if (raw)
    {
      if (! read_raw_rgba (r, path, &format, &rgba, &w, &h))
        return FALSE;
    }
  else if (is_deep_png (path))
    {
      decoded = gimp_next_load_patch_png (path, NULL, &error);
      if (! decoded)
        return native_error (r, error, "path");
      w = gegl_buffer_get_width (decoded);
      h = gegl_buffer_get_height (decoded);
    }
  else
    {
      GdkPixbuf *pb = gdk_pixbuf_new_from_file (path, &error);
      GdkPixbuf *pb_rgba;
      gint       stride, y;
      const guchar *pixels;

      if (! pb)
        return native_error (r, error, "path");
      pb_rgba = gdk_pixbuf_get_has_alpha (pb) ? g_object_ref (pb) : gdk_pixbuf_add_alpha (pb, FALSE, 0, 0, 0);
      g_object_unref (pb);
      w = gdk_pixbuf_get_width (pb_rgba);
      h = gdk_pixbuf_get_height (pb_rgba);
      stride = gdk_pixbuf_get_rowstride (pb_rgba);
      pixels = gdk_pixbuf_get_pixels (pb_rgba);
      rgba = g_malloc ((gsize) w * (gsize) h * 4u);
      for (y = 0; y < h; y++)
        memcpy (rgba + (gsize) y * w * 4u, pixels + (gsize) y * stride, (gsize) w * 4u);
      g_object_unref (pb_rgba);
    }

  if (target_mask)
    {
      GeglBuffer *buf = gimp_drawable_get_buffer (drawable);
      gint        mw = gegl_buffer_get_width (buf);
      gint        mh = gegl_buffer_get_height (buf);
      GeglRectangle rect = { 0, 0, mw, mh };
      gint        src_stride = w * babl_format_get_bytes_per_pixel (format);

      if (w != mw || h != mh)
        {
          g_free (rgba);
          return fail (r, "INVALID_ARGUMENT",
                       "Mask replacement buffer dimensions do not match layer mask",
                       "width");
        }

      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Update layer mask");
      gimp_drawable_push_undo (drawable, "Update layer mask", NULL, 0, 0, mw, mh);
      if (decoded)
        gegl_buffer_copy (decoded, &rect, GEGL_ABYSS_NONE, buf, &rect);
      else
        gegl_buffer_set (buf, &rect, 0, format, rgba, src_stride);
      gimp_drawable_update (drawable, 0, 0, mw, mh);
      gimp_image_undo_group_end (image);
    }
  else
    {
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Update layer pixels");
      if (resize_canvas && (w != gimp_image_get_width (image) || h != gimp_image_get_height (image)))
        {
          resize_previous_selection (r->doc, w, h, 0, 0);
          gimp_image_resize (image, gimp_get_user_context (image->gimp), w, h, 0, 0, NULL);
        }
      rasterize_layer_content (layer);
      if (! gimp_drawable_has_alpha (drawable))
        gimp_layer_add_alpha (layer);
      cur_w = gimp_item_get_width (GIMP_ITEM (layer));
      cur_h = gimp_item_get_height (GIMP_ITEM (layer));
      if (cur_w != w || cur_h != h)
        gimp_item_resize (GIMP_ITEM (layer), gimp_get_user_context (image->gimp),
                          GIMP_FILL_TRANSPARENT, w, h, 0, 0);
      gimp_drawable_push_undo (drawable, "Update layer pixels", NULL, 0, 0, w, h);
      {
        GeglRectangle rect = { 0, 0, w, h };
        GeglBuffer   *buf = gimp_drawable_get_buffer (drawable);
        if (decoded)
          gegl_buffer_copy (decoded, &rect, GEGL_ABYSS_NONE, buf, &rect);
        else
          gegl_buffer_set (buf, &rect, 0, format, rgba, GEGL_AUTO_ROWSTRIDE);
      }
      gimp_drawable_update (drawable, 0, 0, w, h);
      gimp_image_undo_group_end (image);
    }
  g_free (rgba);
  r->doc->revision++;
  return TRUE;
}

static gboolean
set_ai_recipe_cmd (Request   *r,
                   GimpLayer *layer)
{
  JsonNode *recipe_node = NULL;

  if (! json_object_has_member (r->args, "recipe"))
    return invalid (r, "recipe");
  recipe_node = json_object_get_member (r->args, "recipe");
  if (! recipe_node || JSON_NODE_HOLDS_NULL (recipe_node))
    {
      gimp_item_parasite_detach (GIMP_ITEM (layer), AI_RECIPE_PARASITE_NAME, TRUE);
      r->doc->revision++;
      return TRUE;
    }
  if (! JSON_NODE_HOLDS_OBJECT (recipe_node))
    return invalid (r, "recipe");

  attach_parasite_json (GIMP_ITEM (layer),
                        AI_RECIPE_PARASITE_NAME,
                        json_node_get_object (recipe_node),
                        TRUE);
  r->doc->revision++;
  return TRUE;
}

/* Deep PSD mattes store coverage as RGB sample values, without a transfer
 * curve. Preserve those values and the existing alpha-as-matte convention. */
static gfloat *
read_deep_matte (GeglBuffer *source,
                 gint        lw,
                 gint        lh,
                 gboolean    crop,
                 gint        ox,
                 gint        oy,
                 gboolean    invert)
{
  gint                pw = gegl_buffer_get_width (source);
  gint                ph = gegl_buffer_get_height (source);
  gsize               count = (gsize) pw * ph;
  g_autofree guint16 *rgba = g_new (guint16, count * 4);
  gfloat             *gray = g_new (gfloat, (gsize) lw * lh);
  gboolean            alpha = FALSE;
  gint                x, y;
  gsize               i;

  gegl_buffer_get (source, NULL, 1.0, babl_format ("R'G'B'A u16"),
                   rgba, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
  for (i = 0; i < count; i++)
    if (rgba[4 * i + 3] < 250 * 257)
      {
        alpha = TRUE;
        break;
      }
  for (y = 0; y < lh; y++)
    {
      gint64 sy = crop ? (gint64) y + oy : (gint64) y * ph / lh;

      for (x = 0; x < lw; x++)
        {
          gint64 sx = crop ? (gint64) x + ox : (gint64) x * pw / lw;
          gfloat v = 0;

          if (sx >= 0 && sx < pw && sy >= 0 && sy < ph)
            {
              const guint16 *p = rgba + ((gsize) sy * pw + sx) * 4;

              v = (alpha ? p[3] : 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]) / 65535.0;
            }
          gray[(gsize) y * lw + x] = invert ? 1.0f - v : v;
        }
    }
  return gray;
}

static gboolean
mask_from_png_cmd (Request   *r,
                   GimpLayer *layer)
{
  const gchar  *path = get_string (r->args, "path");
  gboolean      invert = FALSE;
  GError       *error = NULL;
  GdkPixbuf    *pb;
  GdkPixbuf    *scaled = NULL;
  GimpLayerMask *mask;
  GimpImage    *image = r->doc->image;
  gint          lw = gimp_item_get_width (GIMP_ITEM (layer));
  gint          lh = gimp_item_get_height (GIMP_ITEM (layer));
  gint          n_ch, stride, x, y;
  const guchar *pixels;
  gboolean      use_alpha = FALSE;
  gboolean      crop = FALSE;
  gint          ox = 0, oy = 0, pw, ph;
  gpointer      gray;
  const Babl   *format = babl_format ("Y u8");

  mask = gimp_layer_get_mask (layer);
  if (gimp_next_mask_locked (layer))
    return fail (r, "TARGET_LOCKED", "Layer or mask content is locked", "layerId");
  if (json_object_has_member (r->args, "cropToLayer") &&
      ! get_bool (r->args, "cropToLayer", &crop))
    return invalid (r, "cropToLayer");

  if (! path || ! g_path_is_absolute (path))
    return invalid (r, "path");
  if (json_object_has_member (r->args, "invert") && ! get_bool (r->args, "invert", &invert))
    return invalid (r, "invert");

  if (is_deep_png (path))
    {
      g_autoptr (GeglBuffer) source = gimp_next_load_patch_png (path, NULL, &error);

      if (! source)
        return native_error (r, error, "path");
      if (! json_object_has_member (r->args, "cropToLayer"))
        crop = gegl_buffer_get_width (source) == gimp_image_get_width (image) &&
               gegl_buffer_get_height (source) == gimp_image_get_height (image);
      gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
      gray = read_deep_matte (source, lw, lh, crop, ox, oy, invert);
      format = babl_format ("Y float");
      goto apply_mask;
    }

  pb = gdk_pixbuf_new_from_file (path, &error);
  if (! pb)
    return native_error (r, error, "path");
  pw = gdk_pixbuf_get_width (pb);
  ph = gdk_pixbuf_get_height (pb);
  /* Explicit FALSE keeps layer-local mattes aligned even if a translated
   * layer happens to have the same dimensions as the canvas. */
  if (! json_object_has_member (r->args, "cropToLayer"))
    crop = pw == gimp_image_get_width (image) && ph == gimp_image_get_height (image);
  if (crop)
    {
      gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
      scaled = g_object_ref (pb);
    }
  else if (pw != lw || ph != lh)
    scaled = gdk_pixbuf_scale_simple (pb, lw, lh, GDK_INTERP_BILINEAR);
  else
    scaled = g_object_ref (pb);
  g_object_unref (pb);

  if (! scaled)
    return fail (r, "FAILED", "Cannot scale mask", "path");
  pw = gdk_pixbuf_get_width (scaled);
  ph = gdk_pixbuf_get_height (scaled);
  n_ch = gdk_pixbuf_get_n_channels (scaled);
  stride = gdk_pixbuf_get_rowstride (scaled);
  pixels = gdk_pixbuf_get_pixels (scaled);

  /* Detect whether alpha carries matte data (not solid 255 everywhere). */
  if (n_ch >= 4)
    {
      for (y = 0; y < ph && ! use_alpha; y++)
        {
          const guchar *row = pixels + (gsize) y * stride;
          for (x = 0; x < pw; x++)
            if (row[x * n_ch + 3] < 250)
              {
                use_alpha = TRUE;
                break;
              }
        }
    }

  gray = g_malloc ((gsize) lw * (gsize) lh);
  for (y = 0; y < lh; y++)
    {
      gint64        sy = (gint64) oy + y;
      const guchar *row = sy >= 0 && sy < ph ? pixels + (gsize) sy * stride : NULL;
      guchar       *out = (guchar *) gray + (gsize) y * lw;

      for (x = 0; x < lw; x++)
        {
          gint64 sx = (gint64) ox + x;
          guchar v = 0;

          if (row && sx >= 0 && sx < pw)
            {
              const guchar *px = row + sx * n_ch;

              v = use_alpha ? px[3] :
                  (guchar) CLAMP ((gint) round (0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2]), 0, 255);
            }
          out[x] = invert ? (guchar) (255 - v) : v;
        }
    }
  g_object_unref (scaled);

apply_mask:
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_MASK, "Apply mask from matte");
  if (! mask)
    {
      mask = gimp_layer_create_mask (layer, GIMP_ADD_MASK_WHITE, NULL);
      if (! mask || ! gimp_layer_add_mask (layer, mask, FALSE, TRUE, &error))
        {
          gimp_image_undo_group_end (image);
          g_free (gray);
          return native_error (r, error, "layerId");
        }
    }
  gimp_drawable_push_undo (GIMP_DRAWABLE (mask), "Update layer mask", NULL, 0, 0, lw, lh);
  {
    GeglRectangle rect = { 0, 0, lw, lh };
    GeglBuffer   *buf = gimp_drawable_get_buffer (GIMP_DRAWABLE (mask));
    gegl_buffer_set (buf, &rect, 0, format, gray, GEGL_AUTO_ROWSTRIDE);
  }
  gimp_drawable_update (GIMP_DRAWABLE (mask), 0, 0, lw, lh);
  gimp_image_undo_group_end (image);
  g_free (gray);
  r->doc->revision++;
  return TRUE;
}

static const gchar *
parasite_string (GimpItem    *item,
                 const gchar *name)
{
  const GimpParasite *p = gimp_item_parasite_find (item, name);
  guint32             size = 0;
  const gchar        *data = p ? gimp_parasite_get_data (p, &size) : NULL;

  return data && size > 1 && data[size - 1] == 0 && strlen (data) == size - 1 ? data : NULL;
}

static void
attach_uid (GimpItem    *item,
            const gchar *name,
            const gchar *uid,
            gboolean     undo)
{
  GimpParasite *p = gimp_parasite_new (name, GIMP_PARASITE_PERSISTENT | GIMP_PARASITE_UNDOABLE,
                                       strlen (uid) + 1, uid);

  gimp_item_parasite_attach (item, p, undo);
  gimp_parasite_free (p);
}

/* Visit owners first, since a companion can precede its owner in the stack. */
static void
remap_item_uids (GimpItem   *item,
                 GHashTable *uids,
                 gboolean    companions)
{
  GimpContainer *children = gimp_viewable_get_children (GIMP_VIEWABLE (item));
  const gchar   *key = companions ? FX_OWNER_PARASITE_NAME : LAYER_UID_PARASITE_NAME;
  const gchar   *old = parasite_string (item, key);
  gint           i;

  if (old && ! companions)
    {
      gchar *uid = g_uuid_string_random ();

      g_hash_table_replace (uids, g_strdup (old), uid);
      /* Must pass undo=TRUE on an attached item inside add_layer's undo group
       * because upstream gimp_item_parasite_attach() unconditionally ends an
       * undo group for undoable parasites even when push_undo is FALSE. */
      attach_uid (item, key, uid, TRUE);
    }
  else if (old)
    {
      const gchar *uid = g_hash_table_lookup (uids, old);

      if (uid)
        attach_uid (item, key, uid, TRUE);
      else
        gimp_item_parasite_detach (item, key, TRUE);
    }

  for (i = 0; children && i < gimp_container_get_n_children (children); i++)
    remap_item_uids (GIMP_ITEM (gimp_container_get_child_by_index (children, i)),
                     uids, companions);
}

static void
remap_duplicated_subtree_uids (GimpItem *root)
{
  g_autoptr (GHashTable) uids = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, g_free);

  remap_item_uids (root, uids, FALSE);
  remap_item_uids (root, uids, TRUE);
}

static GimpLayer *
find_adjacent_fx_companion (GimpContainer *siblings,
                            GimpLayer     *layer,
                            const gchar   *old_uid)
{
  gint              index = gimp_item_get_index (GIMP_ITEM (layer));
  gint              count = gimp_container_get_n_children (siblings);
  gint              owner_count = 0, fx_count = 0;
  gint              named_owners = 0, named_fx = 0;
  const gchar      *name = gimp_object_get_name (layer);
  g_autofree gchar *fx_name = g_strdup_printf ("%s · fx", name);
  g_autofree gchar *legacy_id = g_strdup_printf ("layer-%d", gimp_item_get_id (GIMP_ITEM (layer)));
  GimpLayer        *match = NULL;
  gint              i, offset;

  if (index < 0)
    return NULL;

  /* Reordering can leave either neighbor in another owner's usual FX slot.
   * Count only this parent's copies, since a duplicated group has its own
   * complete set of owners and companions. */
  for (i = 0; old_uid && i < count; i++)
    {
      GimpItem    *item = GIMP_ITEM (gimp_container_get_child_by_index (siblings, i));
      const gchar *owner = parasite_string (item, FX_OWNER_PARASITE_NAME);

      if (str_eq (owner, old_uid))
        {
          fx_count++;
          if (str_eq (gimp_object_get_name (item), fx_name))
            named_fx++;
        }
      else if (! owner && ! parasite_string (item, FX_HOST_PARASITE_NAME) &&
               str_eq (parasite_string (item, LAYER_UID_PARASITE_NAME), old_uid))
        {
          owner_count++;
          if (str_eq (gimp_object_get_name (item), name))
            named_owners++;
        }
    }

  for (offset = -1; offset <= 1; offset += 2)
    {
      GimpItem    *candidate;
      const gchar *owner;
      const gchar *host;

      if (index + offset < 0 || index + offset >= count)
        continue;
      candidate = GIMP_ITEM (gimp_container_get_child_by_index (siblings, index + offset));
      owner = parasite_string (candidate, FX_OWNER_PARASITE_NAME);
      host = parasite_string (candidate, FX_HOST_PARASITE_NAME);
      if (owner && ! str_eq (owner, old_uid))
        continue;
      /* A missing companion makes even canonical adjacency unsafe.
       * Only an explicit legacy host ID can resolve an incomplete set. */
      if (host ? ! str_eq (host, legacy_id) : (! owner || fx_count < owner_count))
        continue;

      /* For complete but colliding sets require a unique named pair on
       * either side. A stale legacy ID cannot override a conflicting name. */
      if (fx_count >= owner_count && (owner_count > 1 || fx_count > 1) &&
          (named_owners != 1 || named_fx != 1 ||
           ! str_eq (gimp_object_get_name (candidate), fx_name)))
        continue;
      if (match)
        return NULL;
      match = GIMP_LAYER (candidate);
    }
  return match;
}

typedef struct
{
  GimpLayer *owner;
  GimpLayer *fx;
} FxOwnerPair;

/* Resolve every pair against the original sibling counts. Retagging as we
 * walk could make an ambiguous FX look unique to the last remaining owner. */
static void
collect_colliding_fx_owners (GimpContainer *layers,
                             const gchar   *uid,
                             GimpLayer     *self,
                             GArray        *pairs)
{
  gint i;

  for (i = 0; layers && i < gimp_container_get_n_children (layers); i++)
    {
      GimpLayer *other = GIMP_LAYER (gimp_container_get_child_by_index (layers, i));
      GimpItem  *item = GIMP_ITEM (other);

      if (other != self && str_eq (parasite_string (item, LAYER_UID_PARASITE_NAME), uid) &&
          ! parasite_string (item, FX_OWNER_PARASITE_NAME) &&
          ! parasite_string (item, FX_HOST_PARASITE_NAME))
        {
          FxOwnerPair pair = { other, find_adjacent_fx_companion (layers, other, uid) };

          g_array_append_val (pairs, pair);
        }
      collect_colliding_fx_owners (gimp_viewable_get_children (GIMP_VIEWABLE (other)),
                                   uid, self, pairs);
    }
}

static GimpLayer *
find_fx_companion (GimpContainer *layers,
                   const gchar   *uid,
                   gboolean       recursive)
{
  gint i;

  for (i = 0; layers && i < gimp_container_get_n_children (layers); i++)
    {
      GimpLayer   *cand = GIMP_LAYER (gimp_container_get_child_by_index (layers, i));
      const gchar *owner = parasite_string (GIMP_ITEM (cand), FX_OWNER_PARASITE_NAME);

      if (str_eq (owner, uid))
        return cand;
      if (recursive)
        {
          GimpContainer *children = gimp_viewable_get_children (GIMP_VIEWABLE (cand));
          GimpLayer     *found = find_fx_companion (children, uid, TRUE);

          if (found)
            return found;
        }
    }
  return NULL;
}

static void
blend_src_over (gfloat *dst_px,
                gdouble sr,
                gdouble sg,
                gdouble sb,
                gdouble sa)
{
  gdouble da = dst_px[3];
  gdouble out_a = sa + da * (1.0 - sa);

  if (out_a <= 1e-6)
    {
      dst_px[0] = dst_px[1] = dst_px[2] = dst_px[3] = 0;
      return;
    }
  dst_px[0] = (sr * sa + dst_px[0] * da * (1.0 - sa)) / out_a;
  dst_px[1] = (sg * sa + dst_px[1] * da * (1.0 - sa)) / out_a;
  dst_px[2] = (sb * sa + dst_px[2] * da * (1.0 - sa)) / out_a;
  dst_px[3] = out_a;
}

static gboolean
apply_style_cmd (Request   *r,
                 GimpLayer *layer)
{
  GimpImage   *image = r->doc->image;
  JsonNode    *styles_node = json_object_get_member (r->args, "styles");
  JsonObject  *styles;
  NcBlendRanges ranges = { 0 };
  gdouble      global_angle = 135.0;
  gint         lw, lh, ox = 0, oy = 0, pad = 0, ow, oh, x, y;
  gfloat      *src_rgba;
  gfloat      *alpha_pad;
  gfloat      *blur_tmp;
  gfloat      *out_rgba;
  gboolean     any_enabled = FALSE;
  JsonObject  *stroke_o = NULL, *oglow_o = NULL, *iglow_o = NULL, *ishadow_o = NULL;
  JsonObject  *dshadow_o = NULL, *bevel_o = NULL, *col_o = NULL, *grad_o = NULL;
  gboolean     has_stroke = FALSE, has_oglow = FALSE, has_iglow = FALSE, has_ishadow = FALSE;
  gboolean     has_dshadow = FALSE, has_bevel = FALSE, has_col = FALSE, has_grad = FALSE;
  const gchar *uid = parasite_string (GIMP_ITEM (layer), LAYER_UID_PARASITE_NAME);
  g_autofree gchar *new_uid = NULL;
  g_autoptr (GArray) collisions = g_array_new (FALSE, FALSE, sizeof (FxOwnerPair));
  GimpLayer   *existing_fx;
  GimpLayer   *parent = gimp_layer_get_parent (layer);
  GimpContainer *layers = gimp_image_get_layers (image);
  GimpContainer *siblings = parent ? gimp_viewable_get_children (GIMP_VIEWABLE (parent)) : layers;

  if (! styles_node || ! JSON_NODE_HOLDS_OBJECT (styles_node))
    return invalid (r, "styles");
  if (gimp_viewable_get_children (GIMP_VIEWABLE (layer)))
    return fail (r, "UNSUPPORTED_TARGET", "Layer styles apply to raster, text, or shape layers", "layerId");

  styles = json_node_get_object (styles_node);
  if (! nc_blend_ranges (styles, &ranges))
    return invalid (r, "styles.blendIf");
  if (json_object_has_member (styles, "globalLightAngle"))
    get_number (styles, "globalLightAngle", &global_angle);

  #define CHECK_FX(field, obj_var, flag_var) \
    if (json_object_has_member (styles, field) && JSON_NODE_HOLDS_OBJECT (json_object_get_member (styles, field))) { \
      obj_var = json_object_get_object_member (styles, field); \
      get_bool (obj_var, "enabled", &flag_var); \
      if (flag_var) any_enabled = TRUE; \
    }
  CHECK_FX ("stroke", stroke_o, has_stroke);
  CHECK_FX ("outerGlow", oglow_o, has_oglow);
  CHECK_FX ("innerGlow", iglow_o, has_iglow);
  CHECK_FX ("innerShadow", ishadow_o, has_ishadow);
  CHECK_FX ("dropShadow", dshadow_o, has_dshadow);
  CHECK_FX ("bevel", bevel_o, has_bevel);
  CHECK_FX ("colorOverlay", col_o, has_col);
  CHECK_FX ("gradientOverlay", grad_o, has_grad);
  #undef CHECK_FX

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Update Layer Styles");
  attach_parasite_json (GIMP_ITEM (layer), STYLES_PARASITE_NAME, styles, TRUE);
  if (uid)
    collect_colliding_fx_owners (layers, uid, layer, collisions);
  if (! uid || collisions->len)
    {
      guint i;

      existing_fx = find_adjacent_fx_companion (siblings, layer, uid);
      /* Leave ambiguous companions on the old UID, with no owner to claim
       * them on a subsequent edit. Keep each proven pair together. */
      for (i = 0; i < collisions->len; i++)
        {
          FxOwnerPair pair = g_array_index (collisions, FxOwnerPair, i);
          g_autofree gchar *other_uid = g_uuid_string_random ();

          attach_uid (GIMP_ITEM (pair.owner), LAYER_UID_PARASITE_NAME, other_uid, TRUE);
          if (pair.fx && pair.fx != existing_fx)
            attach_uid (GIMP_ITEM (pair.fx), FX_OWNER_PARASITE_NAME, other_uid, TRUE);
        }
      new_uid = g_uuid_string_random ();
      uid = new_uid;
      attach_uid (GIMP_ITEM (layer), LAYER_UID_PARASITE_NAME, uid, TRUE);
      if (existing_fx)
        attach_uid (GIMP_ITEM (existing_fx), FX_OWNER_PARASITE_NAME, uid, TRUE);
    }
  else
    {
      existing_fx = find_fx_companion (siblings, uid, FALSE);
      if (! existing_fx)
        existing_fx = find_fx_companion (layers, uid, TRUE);
    }

  if (! any_enabled)
    {
      if (existing_fx)
        gimp_image_remove_layer (image, existing_fx, TRUE, NULL);
      gimp_image_undo_group_end (image);
      r->doc->revision++;
      return TRUE;
    }

  lw = gimp_item_get_width (GIMP_ITEM (layer));
  lh = gimp_item_get_height (GIMP_ITEM (layer));
  gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);

  /* Compute outer padding needed for Drop Shadow, Outer Glow, and Stroke. */
  if (has_dshadow)
    {
      gdouble blur = 16.0, dist = 10.0;
      get_number (dshadow_o, "blur", &blur);
      get_number (dshadow_o, "distance", &dist);
      pad = MAX (pad, (gint) ceil (blur * 2.0 + dist + 4.0));
    }
  if (has_oglow)
    {
      gdouble radius = 16.0;
      get_number (oglow_o, "radius", &radius);
      pad = MAX (pad, (gint) ceil (radius * 2.2 + 4.0));
    }
  if (has_stroke)
    {
      gdouble sz = 4.0;
      get_number (stroke_o, "size", &sz);
      pad = MAX (pad, (gint) ceil (sz + 4.0));
    }
  pad = CLAMP (pad, 0, 160);
  ow = lw + pad * 2;
  oh = lh + pad * 2;

  src_rgba = g_new (gfloat, (gsize) lw * (gsize) lh * 4u);
  {
    GeglRectangle rect = { 0, 0, lw, lh };
    gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)),
                     &rect, 1.0, babl_format ("R'G'B'A float"),
                     src_rgba, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
  }

  alpha_pad = g_malloc0 ((gsize) ow * (gsize) oh * sizeof (gfloat));
  blur_tmp = g_malloc0 ((gsize) ow * (gsize) oh * sizeof (gfloat));
  out_rgba = g_new0 (gfloat, (gsize) ow * (gsize) oh * 4u);

  for (y = 0; y < lh; y++)
    for (x = 0; x < lw; x++)
      alpha_pad[(gsize) (y + pad) * ow + (x + pad)] = src_rgba[((gsize) y * lw + x) * 4u + 3];

  /* 1. Drop Shadow (behind layer, outside alpha) */
  if (has_dshadow)
    {
      gdouble blur = 16.0, dist = 10.0, op = 0.55, ang = global_angle;
      guchar  cr = 0, cg = 0, cb = 0;
      const gchar *hex = optional_string (dshadow_o, "color", "#000000");
      gint    dx, dy;

      get_number (dshadow_o, "blur", &blur);
      get_number (dshadow_o, "distance", &dist);
      get_number (dshadow_o, "opacity", &op);
      if (json_object_has_member (dshadow_o, "angle"))
        get_number (dshadow_o, "angle", &ang);
      parse_hex_rgb_u8 (hex, &cr, &cg, &cb);
      dx = (gint) round (cos (ang * G_PI / 180.0) * dist);
      dy = (gint) round (sin (ang * G_PI / 180.0) * dist);
      blur_plane_f32 (alpha_pad, blur_tmp, ow, oh, (gint) round (blur));

      for (y = 0; y < oh; y++)
        for (x = 0; x < ow; x++)
          {
            gint sx = x - dx, sy = y - dy;
            if (sx >= 0 && sx < ow && sy >= 0 && sy < oh)
              {
                gdouble sa = blur_tmp[(gsize) sy * ow + sx] * op * (1.0 - alpha_pad[(gsize) y * ow + x]);
                if (sa > 0.0)
                  blend_src_over (out_rgba + ((gsize) y * ow + x) * 4u, cr / 255.0, cg / 255.0, cb / 255.0, sa);
              }
          }
    }

  /* 2. Outer Glow */
  if (has_oglow)
    {
      gdouble radius = 16.0, op = 0.75;
      guchar  cr = 94, cg = 163, cb = 255;
      const gchar *hex = optional_string (oglow_o, "color", "#5EA3FF");

      get_number (oglow_o, "radius", &radius);
      get_number (oglow_o, "opacity", &op);
      parse_hex_rgb_u8 (hex, &cr, &cg, &cb);
      blur_plane_f32 (alpha_pad, blur_tmp, ow, oh, (gint) round (radius));

      for (y = 0; y < oh; y++)
        for (x = 0; x < ow; x++)
          {
            gdouble a0 = alpha_pad[(gsize) y * ow + x];
            gdouble sa = CLAMP (blur_tmp[(gsize) y * ow + x] * 1.45, 0.0, 1.0) * op * (1.0 - a0);
            if (sa > 0.0)
              blend_src_over (out_rgba + ((gsize) y * ow + x) * 4u, cr / 255.0, cg / 255.0, cb / 255.0, sa);
          }
    }

  /* 3. Color Overlay & Gradient Overlay (inside layer alpha) */
  if (has_col)
    {
      gdouble op = 0.5;
      guchar  cr = 59, cg = 130, cb = 246;
      const gchar *hex = optional_string (col_o, "color", "#3B82F6");

      get_number (col_o, "opacity", &op);
      parse_hex_rgb_u8 (hex, &cr, &cg, &cb);
      for (y = 0; y < lh; y++)
        for (x = 0; x < lw; x++)
          {
            gdouble sa = alpha_pad[(gsize) (y + pad) * ow + (x + pad)] * op;
            if (sa > 0.0)
              blend_src_over (out_rgba + ((gsize) (y + pad) * ow + (x + pad)) * 4u,
                              cr / 255.0, cg / 255.0, cb / 255.0, sa);
          }
    }

  if (has_grad)
    {
      gdouble op = 0.65, ang = 90.0;
      guchar  r1 = 59, g1 = 130, b1 = 246, r2 = 168, g2 = 85, b2 = 247;
      gdouble ca, sa_ang;

      get_number (grad_o, "opacity", &op);
      get_number (grad_o, "angle", &ang);
      parse_hex_rgb_u8 (optional_string (grad_o, "startColor", "#3B82F6"), &r1, &g1, &b1);
      parse_hex_rgb_u8 (optional_string (grad_o, "endColor", "#A855F7"), &r2, &g2, &b2);
      ca = cos (ang * G_PI / 180.0);
      sa_ang = sin (ang * G_PI / 180.0);

      for (y = 0; y < lh; y++)
        for (x = 0; x < lw; x++)
          {
            gdouble a0 = alpha_pad[(gsize) (y + pad) * ow + (x + pad)];
            if (a0 > 0.0)
              {
                gdouble nx = (lw > 1) ? ((gdouble) x / (lw - 1) - 0.5) : 0.0;
                gdouble ny = (lh > 1) ? ((gdouble) y / (lh - 1) - 0.5) : 0.0;
                gdouble t = CLAMP (nx * ca + ny * sa_ang + 0.5, 0.0, 1.0);
                gdouble cr = (r1 + (r2 - r1) * t) / 255.0;
                gdouble cg = (g1 + (g2 - g1) * t) / 255.0;
                gdouble cb = (b1 + (b2 - b1) * t) / 255.0;
                blend_src_over (out_rgba + ((gsize) (y + pad) * ow + (x + pad)) * 4u, cr, cg, cb, a0 * op);
              }
          }
    }

  /* 4. Inner Shadow */
  if (has_ishadow)
    {
      gdouble blur = 10.0, dist = 6.0, op = 0.55, ang = global_angle;
      guchar  cr = 0, cg = 0, cb = 0;
      gint    dx, dy;

      get_number (ishadow_o, "blur", &blur);
      get_number (ishadow_o, "distance", &dist);
      get_number (ishadow_o, "opacity", &op);
      if (json_object_has_member (ishadow_o, "angle"))
        get_number (ishadow_o, "angle", &ang);
      parse_hex_rgb_u8 (optional_string (ishadow_o, "color", "#000000"), &cr, &cg, &cb);
      dx = (gint) round (cos (ang * G_PI / 180.0) * dist);
      dy = (gint) round (sin (ang * G_PI / 180.0) * dist);
      blur_plane_f32 (alpha_pad, blur_tmp, ow, oh, (gint) round (blur));

      for (y = 0; y < oh; y++)
        for (x = 0; x < ow; x++)
          {
            gdouble a0 = alpha_pad[(gsize) y * ow + x];
            if (a0 > 0.0)
              {
                gint    sx = CLAMP (x - dx, 0, ow - 1);
                gint    sy = CLAMP (y - dy, 0, oh - 1);
                gdouble inv = 1.0 - blur_tmp[(gsize) sy * ow + sx];
                gdouble sa = inv * op * a0;
                if (sa > 0.0)
                  blend_src_over (out_rgba + ((gsize) y * ow + x) * 4u, cr / 255.0, cg / 255.0, cb / 255.0, sa);
              }
          }
    }

  /* 5. Inner Glow */
  if (has_iglow)
    {
      gdouble radius = 12.0, op = 0.65;
      guchar  cr = 255, cg = 255, cb = 255;

      get_number (iglow_o, "radius", &radius);
      get_number (iglow_o, "opacity", &op);
      parse_hex_rgb_u8 (optional_string (iglow_o, "color", "#FFFFFF"), &cr, &cg, &cb);
      blur_plane_f32 (alpha_pad, blur_tmp, ow, oh, (gint) round (radius));

      for (y = 0; y < oh; y++)
        for (x = 0; x < ow; x++)
          {
            gdouble a0 = alpha_pad[(gsize) y * ow + x];
            if (a0 > 0.0)
              {
                gdouble sa = CLAMP ((1.0 - blur_tmp[(gsize) y * ow + x]) * 1.4, 0.0, 1.0) * op * a0;
                if (sa > 0.0)
                  blend_src_over (out_rgba + ((gsize) y * ow + x) * 4u, cr / 255.0, cg / 255.0, cb / 255.0, sa);
              }
          }
    }

  /* 6. Bevel & Emboss (directional highlight + shadow from blurred alpha heightfield) */
  if (has_bevel)
    {
      gdouble depth = 6.0, op = 0.55, ang = global_angle;
      gdouble lx, ly;

      get_number (bevel_o, "size", &depth);
      get_number (bevel_o, "opacity", &op);
      if (json_object_has_member (bevel_o, "angle"))
        get_number (bevel_o, "angle", &ang);
      lx = cos (ang * G_PI / 180.0);
      ly = sin (ang * G_PI / 180.0);
      blur_plane_f32 (alpha_pad, blur_tmp, ow, oh, MAX (1, (gint) round (depth)));

      for (y = 1; y < oh - 1; y++)
        for (x = 1; x < ow - 1; x++)
          {
            gdouble a0 = alpha_pad[(gsize) y * ow + x];
            if (a0 > 0.0)
              {
                gdouble gx = blur_tmp[(gsize) y * ow + (x + 1)] - blur_tmp[(gsize) y * ow + (x - 1)];
                gdouble gy = blur_tmp[(gsize) (y + 1) * ow + x] - blur_tmp[(gsize) (y - 1) * ow + x];
                gdouble dot = (gx * lx + gy * ly) * 3.2;
                if (dot > 0.01)
                  blend_src_over (out_rgba + ((gsize) y * ow + x) * 4u, 1.0, 1.0, 1.0, CLAMP (dot, 0.0, 1.0) * op * a0);
                else if (dot < -0.01)
                  blend_src_over (out_rgba + ((gsize) y * ow + x) * 4u, 0.0, 0.0, 0.0, CLAMP (-dot, 0.0, 1.0) * op * a0);
              }
          }
    }

  /* 7. Stroke (Outside / Inside / Center via fast exact distance disk check on alpha) */
  if (has_stroke)
    {
      gdouble      sz = 4.0, op = 1.0;
      guchar       cr = 255, cg = 255, cb = 255;
      const gchar *pos_str = optional_string (stroke_o, "position", "outside");
      gint         r_px;

      get_number (stroke_o, "size", &sz);
      get_number (stroke_o, "opacity", &op);
      parse_hex_rgb_u8 (optional_string (stroke_o, "color", "#FFFFFF"), &cr, &cg, &cb);
      r_px = CLAMP ((gint) round (sz), 1, 64);

      /* Use separable blur thresholded steeply for ultra-fast smooth antialiased dilation/erosion! */
      blur_plane_f32 (alpha_pad, blur_tmp, ow, oh, r_px);
      for (y = 0; y < oh; y++)
        for (x = 0; x < ow; x++)
          {
            gdouble a0 = alpha_pad[(gsize) y * ow + x];
            gdouble b0 = blur_tmp[(gsize) y * ow + x];
            gdouble ring = 0.0;

            if (str_eq (pos_str, "outside"))
              {
                gdouble dilated = smoothstep_d (0.04, 0.22, b0);
                ring = dilated * (1.0 - a0);
              }
            else if (str_eq (pos_str, "inside"))
              {
                gdouble eroded = smoothstep_d (0.78, 0.96, b0);
                ring = a0 * (1.0 - eroded);
              }
            else /* center */
              {
                gdouble dilated = smoothstep_d (0.14, 0.32, b0);
                gdouble eroded = smoothstep_d (0.68, 0.86, b0);
                ring = CLAMP (dilated - eroded, 0.0, 1.0);
              }
            if (ring * op > 0.0)
              blend_src_over (out_rgba + ((gsize) y * ow + x) * 4u, cr / 255.0, cg / 255.0, cb / 255.0, ring * op);
          }
    }

  /* Write into synced companion FX layer directly above the source layer. */
  if (existing_fx)
    gimp_image_remove_layer (image, existing_fx, TRUE, NULL);
  {
    g_autofree gchar *fx_name = g_strdup_printf ("%s · fx", gimp_object_get_name (layer));
    GimpLayer        *fx_layer = gimp_layer_new (image, ow, oh,
                                                 gimp_image_get_layer_format (image, TRUE),
                                                 fx_name, 1.0, GIMP_LAYER_MODE_NORMAL);
    gint              pos = MAX (0, gimp_item_get_index (GIMP_ITEM (layer)));

    {
      GeglRectangle rect = { 0, 0, ow, oh };
      gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (fx_layer)),
                       &rect, 0, babl_format ("R'G'B'A float"), out_rgba, GEGL_AUTO_ROWSTRIDE);
    }
    gimp_item_set_offset (GIMP_ITEM (fx_layer), ox - pad, oy - pad);
    attach_uid (GIMP_ITEM (fx_layer), FX_OWNER_PARASITE_NAME, uid, FALSE);
    gimp_image_add_layer (image, fx_layer, parent, pos, TRUE);
    set_id (r->data, "fxLayerId", "layer", gimp_item_get_id (GIMP_ITEM (fx_layer)));
  }

  gimp_image_undo_group_end (image);
  g_free (src_rgba);
  g_free (alpha_pad);
  g_free (blur_tmp);
  g_free (out_rgba);
  r->doc->revision++;
  return TRUE;
}

typedef struct
{
  gboolean removes_layers;
  guint64  largest_growth;
} ScaleRisk;

/* Match the rounded endpoints in gimp_item_scale_by_factors_with_origin().
 * Groups scale children relative to their own rounded bounds, so checking
 * every item against just the canvas factors misses nested disappearances. */
static gboolean
check_scale_items (GList     *items,
                   gdouble    sx,
                   gdouble    sy,
                   gint       origin_x,
                   gint       origin_y,
                   gint       dest_x,
                   gint       dest_y,
                   ScaleRisk *risk)
{
  for (GList *it = items; it; it = it->next)
    {
      GimpItem *item = it->data;
      GimpContainer *children = gimp_viewable_get_children (GIMP_VIEWABLE (item));
      gint w = gimp_item_get_width (item), h = gimp_item_get_height (item);
      gint x, y;
      gdouble left, top, width, height;

      if ((children && gimp_container_is_empty (children)) ||
          (! gimp_item_get_parent (item) && gimp_item_is_vector_layer (item)))
        continue;

      gimp_item_get_offset (item, &x, &y);
      left = RINT (sx * ((gdouble) x - origin_x));
      top = RINT (sy * ((gdouble) y - origin_y));
      width = RINT (sx * ((gdouble) x - origin_x + w)) - left;
      height = RINT (sy * ((gdouble) y - origin_y + h)) - top;
      if (width < 1 || height < 1)
        {
          risk->removes_layers = TRUE;
          continue;
        }
      if (width > GIMP_MAX_IMAGE_SIZE || height > GIMP_MAX_IMAGE_SIZE ||
          fabs (left + dest_x) > GIMP_MAX_IMAGE_SIZE || fabs (top + dest_y) > GIMP_MAX_IMAGE_SIZE)
        return FALSE;

      if (children)
        {
          if (! check_scale_items (gimp_item_stack_get_item_iter (GIMP_ITEM_STACK (children)),
                                   width / w, height / h, x, y, left + dest_x, top + dest_y, risk))
            return FALSE;
        }
      else if (width * height > (gdouble) w * h)
        {
          guint64 bytes = (guint64) width * height *
                          babl_format_get_bytes_per_pixel (gimp_drawable_get_format (GIMP_DRAWABLE (item)));
          risk->largest_growth = MAX (risk->largest_growth, bytes);
        }
    }
  return TRUE;
}

static gboolean
scale_image (Request *r)
{
  JsonObject            *args = r->args;
  GimpImage             *image = r->doc->image;
  gint64                 w, h;
  const gchar           *interp_name = optional_string (args, "interpolation", "cubic");
  GimpInterpolationType  interp = GIMP_INTERPOLATION_CUBIC;
  ScaleRisk              risk = { 0 };
  gboolean               confirmed = FALSE;

  if (json_object_has_member (args, "confirmScale") && ! get_bool (args, "confirmScale", &confirmed))
    return invalid (r, "confirmScale");
  if (! get_int (args, "width", &w) || w < 1 || w > 32768)
    return invalid (r, "width");
  if (! get_int (args, "height", &h) || h < 1 || h > 32768)
    return invalid (r, "height");
  if (str_eq (interp_name, "none"))
    interp = GIMP_INTERPOLATION_NONE;
  else if (str_eq (interp_name, "linear"))
    interp = GIMP_INTERPOLATION_LINEAR;
  else if (str_eq (interp_name, "cubic"))
    interp = GIMP_INTERPOLATION_CUBIC;
  else if (str_eq (interp_name, "nohalo"))
    interp = GIMP_INTERPOLATION_NOHALO;
  else if (str_eq (interp_name, "lohalo"))
    interp = GIMP_INTERPOLATION_LOHALO;
  else
    return invalid (r, "interpolation");

  if (w == gimp_image_get_width (image) && h == gimp_image_get_height (image))
    return TRUE;

  if (! check_scale_items (gimp_image_get_layer_iter (image),
                           (gdouble) w / gimp_image_get_width (image),
                           (gdouble) h / gimp_image_get_height (image), 0, 0, 0, 0, &risk))
    return fail (r, "INVALID_ARGUMENT", "A layer would exceed the size or position limit. "
                 "Choose a smaller size or trim pixels outside the canvas.", "width");

  /* GIMP's default new-image warning is 128 MiB. Include off-canvas
   * pixels here, even when the visible canvas alone would be tiny. */
  if (! confirmed && (risk.removes_layers || risk.largest_growth > 128 * 1024 * 1024))
    {
      const gchar *loss = "Resizing will remove layers that round down to zero pixels.";
      g_autofree gchar *size = g_format_size (risk.largest_growth);
      g_autofree gchar *warning = risk.largest_growth > 128 * 1024 * 1024
        ? g_strdup_printf ("%s%sOne layer alone will use about %s, including off-canvas pixels.",
                           risk.removes_layers ? loss : "", risk.removes_layers ? " " : "", size)
        : g_strdup (loss);
      return fail (r, "SCALE_REQUIRES_CONFIRMATION", warning, "confirmScale");
    }

  {
    g_autoptr (GArray) sources = source_frames (image);
    CanvasEdit edit = begin_canvas_edit (r->doc, GIMP_UNDO_GROUP_IMAGE_SCALE, w, h, interp,
                                         (double) w / gimp_image_get_width (image), 0,
                                         0, (double) h / gimp_image_get_height (image), 0, 0);
    if (sources->len && ! edit.grouped)
      edit.grouped = gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_SCALE, NULL);
    scale_with_boards (image, (gint) w, (gint) h, interp);
    update_source_frames (image, sources, 0, 0, &interp, NULL);
    end_canvas_edit (image, edit);
  }
  r->doc->revision++;
  return TRUE;
}

static gboolean
flip_image (Request *r)
{
  const gchar         *dir = optional_string (r->args, "direction", "horizontal");
  GimpOrientationType  orient;

  if (str_eq (dir, "horizontal"))
    orient = GIMP_ORIENTATION_HORIZONTAL;
  else if (str_eq (dir, "vertical"))
    orient = GIMP_ORIENTATION_VERTICAL;
  else
    return invalid (r, "direction");

  {
    GimpImage *image = r->doc->image;
    gboolean horizontal = orient == GIMP_ORIENTATION_HORIZONTAL;
    CanvasEdit edit = begin_canvas_edit (r->doc, GIMP_UNDO_GROUP_IMAGE_FLIP,
                                         gimp_image_get_width (image), gimp_image_get_height (image),
                                         GIMP_INTERPOLATION_NONE,
                                         horizontal ? -1 : 1, 0, 0, horizontal ? 1 : -1,
                                         horizontal ? gimp_image_get_width (image) : 0,
                                         horizontal ? 0 : gimp_image_get_height (image));
    g_autoptr (GPtrArray) sources = orientation_targets (image, NULL);
    if (sources->len && ! edit.grouped)
      edit.grouped = gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_FLIP, "Flip image");
    gimp_image_flip (image, gimp_get_user_context (image->gimp), orient, NULL);
    orient_sources (sources, dir);
    end_canvas_edit (image, edit);
  }
  r->doc->revision++;
  return TRUE;
}

static gboolean
rotate90_image (Request *r)
{
  const gchar      *dir = optional_string (r->args, "direction", "cw");
  GimpRotationType  rot;

  if (str_eq (dir, "cw"))
    rot = GIMP_ROTATE_DEGREES90;
  else if (str_eq (dir, "ccw"))
    rot = GIMP_ROTATE_DEGREES270;
  else if (str_eq (dir, "180"))
    rot = GIMP_ROTATE_DEGREES180;
  else
    return invalid (r, "direction");

  {
    GimpImage *image = r->doc->image;
    gboolean cw = rot == GIMP_ROTATE_DEGREES90, half = rot == GIMP_ROTATE_DEGREES180;
    gint width = gimp_image_get_width (image), height = gimp_image_get_height (image);
    CanvasEdit edit = begin_canvas_edit (r->doc, GIMP_UNDO_GROUP_IMAGE_ROTATE,
                                         half ? width : height, half ? height : width,
                                         GIMP_INTERPOLATION_NONE,
                                         half ? -1 : 0, half ? 0 : cw ? -1 : 1,
                                         half ? 0 : cw ? 1 : -1, half ? -1 : 0,
                                         half ? width : cw ? height : 0,
                                         half ? height : cw ? 0 : width);
    g_autoptr (GPtrArray) sources = orientation_targets (image, NULL);
    if (sources->len && ! edit.grouped)
      edit.grouped = gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_ROTATE, "Rotate image");
    gimp_image_rotate (image, gimp_get_user_context (image->gimp), rot, NULL);
    orient_sources (sources, dir);
    end_canvas_edit (image, edit);
  }
  r->doc->revision++;
  return TRUE;
}

/* GIMP inherits the bottom layer's parasites. The merged pixels no
 * longer represent its editable source. Strip only source-specific data
 * from the new layer, which the native merge already tracks for undo. */
static void
set_merged_layer (Request *r, GimpLayer *layer)
{
  static const gchar *keys[] = {
    SHAPE_PARASITE_NAME, ADJUSTMENT_PARASITE_NAME, SMART_META, SMART_DATA, NC_FILL_META,
    NC_FILTER_MASK, NC_FILTER_MASK_VERSION, NC_PATH_TYPE, NC_TYPE, NC_BOARD,
    STYLES_PARASITE_NAME, FX_OWNER_PARASITE_NAME, FX_HOST_PARASITE_NAME, AI_RECIPE_PARASITE_NAME
  };
  GimpItem *item = GIMP_ITEM (layer);

  for (guint i = 0; i < G_N_ELEMENTS (keys); i++)
    gimp_item_parasite_detach (item, keys[i], FALSE);
  set_id (r->data, "layerId", "layer", gimp_item_get_id (item));
}

static gboolean
flatten_image_cmd (Request *r)
{
  GimpImage   *image = r->doc->image;
  GimpContext *context = gimp_get_user_context (image->gimp);
  GError      *error = NULL;
  GimpLayer   *flat;

  flat = gimp_image_flatten (image, context, NULL, &error);
  if (! flat)
    return native_error (r, error, "document");
  set_merged_layer (r, flat);
  r->doc->revision++;
  return TRUE;
}

static gboolean
merge_visible_cmd (Request *r)
{
  GimpImage   *image = r->doc->image;
  GimpContext *context = gimp_get_user_context (image->gimp);
  gboolean     discard_invisible = FALSE;
  GList       *merged;

  if (json_object_has_member (r->args, "discardInvisible") &&
      ! get_bool (r->args, "discardInvisible", &discard_invisible))
    return invalid (r, "discardInvisible");

  for (GList *it = gimp_image_get_layer_iter (image); ; it = it->next)
    {
      if (! it)
        return fail (r, "INVALID_TARGET", "There are no visible layers to merge", "document");
      if (gimp_item_get_visible (it->data) && ! gimp_layer_is_floating_sel (it->data)) break;
    }
  merged = gimp_image_merge_visible_layers (image, context, GIMP_EXPAND_AS_NECESSARY,
                                            FALSE, discard_invisible, NULL);
  if (! merged || ! merged->data)
    return fail (r, "FAILED", "Could not merge visible layers", "document");
  set_merged_layer (r, merged->data);
  r->doc->revision++;
  return TRUE;
}

static gboolean
stamp_visible_cmd (Request *r)
{
  GimpImage      *image = r->doc->image;
  GimpProjection *proj = gimp_image_get_projection (image);
  const gchar    *name = optional_string (r->args, "name", "Stamped Visible");
  GeglBuffer     *buf;
  GimpLayer      *layer;

  if (! valid_name (name))
    return invalid (r, "name");
  gimp_pickable_flush (GIMP_PICKABLE (proj));
  buf = gimp_pickable_get_buffer (GIMP_PICKABLE (proj));
  if (! buf)
    return fail (r, "FAILED", "Could not read composite image projection", "document");
  layer = gimp_layer_new_from_gegl_buffer (buf, image,
                                           gimp_image_get_layer_format (image, TRUE),
                                           name, 1.0, GIMP_LAYER_MODE_NORMAL,
                                           gimp_image_get_color_profile (image));
  if (! layer)
    return fail (r, "FAILED", "Could not allocate stamped layer", "document");
  if (! gimp_image_add_layer (image, layer, NULL, 0, TRUE))
    {
      g_object_unref (layer);
      return fail (r, "FAILED", "Could not insert stamped layer", "document");
    }
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
merge_down_cmd (Request   *r,
                GimpLayer *layer)
{
  GimpImage   *image = r->doc->image;
  GimpContext *context = gimp_get_user_context (image->gimp);
  GError      *error = NULL;

  if (GIMP_IS_GROUP_LAYER (layer))
    {
      GimpLayer *merged;
      gboolean isolate = FALSE;

      /* The native pass-through merge consumes every visible sibling
       * below the group, even a locked background. A group-only command
       * can use the isolated mode already computed by the compositor. */
      if (gimp_layer_get_mode (layer) == GIMP_LAYER_MODE_PASS_THROUGH &&
          gimp_item_get_visible (GIMP_ITEM (layer)))
        {
          GimpLayerMode mode;
          GimpLayerColorSpace blend, composite;
          GimpLayerCompositeMode operation;

          gimp_layer_get_effective_mode (layer, &mode, &blend, &composite, &operation);
          if (mode == GIMP_LAYER_MODE_PASS_THROUGH)
            {
              GList *entry = g_list_find (gimp_item_get_container_iter (GIMP_ITEM (layer)), layer);

              for (GList *it = entry ? entry->next : NULL; it; it = it->next)
                if (gimp_item_get_visible (it->data))
                  return fail (r, "INVALID_TARGET",
                               "This Pass Through group depends on the layers below. Switch it to Normal and check its appearance before merging.",
                               "layerId");
            }
          else
            {
              isolate = TRUE;
              gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_LAYERS_MERGE, "Merge layer group");
              gimp_layer_set_mode (layer, mode, TRUE);
              if (gimp_layer_mode_is_blend_space_mutable (mode) &&
                  gimp_layer_get_real_blend_space (layer) != blend)
                gimp_layer_set_blend_space (layer, blend, TRUE);
              if (gimp_layer_mode_is_composite_space_mutable (mode) &&
                  gimp_layer_get_real_composite_space (layer) != composite)
                gimp_layer_set_composite_space (layer, composite, TRUE);
              if (gimp_layer_mode_is_composite_mode_mutable (mode) &&
                  gimp_layer_get_real_composite_mode (layer) != operation)
                gimp_layer_set_composite_mode (layer, operation, TRUE);
            }
        }
      merged = gimp_image_merge_group_layer (image, GIMP_GROUP_LAYER (layer));
      if (isolate) gimp_image_undo_group_end (image);
      if (! merged)
        return fail (r, "FAILED", "Could not merge layer group", "layerId");
      set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (merged)));
    }
  else
    {
      GList *list = g_list_prepend (NULL, layer);
      GList *res = gimp_image_merge_down (image, list, context, GIMP_EXPAND_AS_NECESSARY,
                                          NULL, NULL, &error);
      g_list_free (list);
      if (! res)
        return native_error (r, error, "layerId");
      if (! res->data)
        {
          g_list_free (res);
          return fail (r, "FAILED", "Could not merge layers", "layerId");
        }
      set_merged_layer (r, res->data);
      g_list_free (res);
    }
  r->doc->revision++;
  return TRUE;
}

static gboolean
merge_selected_cmd (Request *r)
{
  GimpImage   *image = r->doc->image;
  g_autoptr (GPtrArray) layers = g_ptr_array_new ();
  GimpLayer   *first;
  GimpLayer   *parent;
  gint         insert_idx;
  GimpLayer   *temp_group;
  GimpLayer   *merged;
  guint        i;

  if (! ordered_layer_roots (r, G_MAXUINT, layers))
    return FALSE;
  if (layers->len == 1)
    return merge_down_cmd (r, g_ptr_array_index (layers, 0));

  first = g_ptr_array_index (layers, 0);
  parent = gimp_layer_get_parent (first);
  insert_idx = gimp_item_get_index (GIMP_ITEM (first));

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_LAYERS_MERGE, "Merge layers");
  temp_group = gimp_group_layer_new (image);
  gimp_object_set_name (GIMP_OBJECT (temp_group), gimp_object_get_name (first));
  if (! gimp_image_add_layer (image, temp_group, parent, insert_idx, TRUE))
    {
      g_object_unref (temp_group);
      gimp_image_undo_group_end (image);
      return fail (r, "FAILED", "Could not create merge group", "layerIds");
    }
  for (i = 0; i < layers->len; i++)
    {
      GimpItem *child = GIMP_ITEM (g_ptr_array_index (layers, i));
      if (child != GIMP_ITEM (temp_group) && ! gimp_viewable_is_ancestor (GIMP_VIEWABLE (child), GIMP_VIEWABLE (temp_group)))
        gimp_image_reorder_item (image, child, GIMP_ITEM (temp_group), (gint) i, TRUE, "Merge layers");
    }
  merged = gimp_image_merge_group_layer (image, GIMP_GROUP_LAYER (temp_group));
  gimp_image_undo_group_end (image);

  if (! merged)
    return fail (r, "FAILED", "Failed to merge selected layers", "layerIds");
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (merged)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
ungroup_layer_cmd (Request   *r,
                   GimpLayer *layer)
{
  GimpImage     *image = r->doc->image;
  GimpContainer *children;
  GimpLayer     *parent;
  gint           base_idx;
  gint           n, i;
  g_autoptr (GPtrArray) items = g_ptr_array_new ();

  if (! GIMP_IS_GROUP_LAYER (layer))
    return fail (r, "INVALID_TARGET", "Ungroup requires a layer group", "layerId");
  children = gimp_viewable_get_children (GIMP_VIEWABLE (layer));
  parent = gimp_layer_get_parent (layer);
  base_idx = gimp_item_get_index (GIMP_ITEM (layer));
  n = children ? gimp_container_get_n_children (children) : 0;
  for (i = 0; i < n; i++)
    g_ptr_array_add (items, gimp_container_get_child_by_index (children, i));

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Ungroup layers");
  for (i = 0; i < (gint) items->len; i++)
    {
      GimpItem *child = GIMP_ITEM (g_ptr_array_index (items, i));
      gimp_image_reorder_item (image, child, GIMP_ITEM (parent), base_idx + i, TRUE, "Ungroup layers");
    }
  gimp_image_remove_layer (image, layer, TRUE, NULL);
  gimp_image_undo_group_end (image);

  if (items->len > 0)
    set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (g_ptr_array_index (items, 0))));
  r->doc->revision++;
  return TRUE;
}

static gboolean
rasterize_layer_cmd (Request   *r,
                     GimpLayer *layer)
{
  gboolean filters = FALSE, disabled = FALSE;
  gboolean adjustment = is_live_adjustment (layer);
  GimpImage *image = r->doc->image;
  GimpContainer *stack = gimp_drawable_get_filters (GIMP_DRAWABLE (layer));

  if (GIMP_IS_GROUP_LAYER (layer))
    return merge_down_cmd (r, layer);

  if (gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
    return fail (r, "TARGET_LOCKED", "Unlock the layer or use its own rasterize command first", "layerId");

  for (gint i = 0; i < gimp_container_get_n_children (stack); i++)
    {
      GimpObject *entry = gimp_container_get_child_by_index (stack, i);

      if (GIMP_IS_DRAWABLE_FILTER (entry) &&
          ! gimp_drawable_filter_get_temporary (GIMP_DRAWABLE_FILTER (entry)))
        {
          if (gimp_filter_get_active (GIMP_FILTER (entry)))
            filters = TRUE;
          else
            disabled = TRUE;
        }
    }
  if (! filters && ! adjustment && ! gimp_item_parasite_find (GIMP_ITEM (layer), SHAPE_PARASITE_NAME) &&
      ! has_live_source (layer))
    {
      set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
      return TRUE;
    }

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Rasterize layer");
  rasterize_layer_content (layer);
  if (filters || adjustment)
    {
      NcGraph *graph = g_object_get_data (G_OBJECT (layer), "nc-effects-graph");
      GeglNode *mask_output = graph && graph->mask ? graph->mix : NULL;
      GeglNode *output = mask_output;
      gboolean hidden = ! gimp_item_get_visible (GIMP_ITEM (layer));

      if (adjustment)
        {
          /* Capture the layer-local backdrop before its own mask, clipping
           * or opacity. Hidden layers are disconnected from their input. */
          if (hidden) gimp_item_set_visible (GIMP_ITEM (layer), TRUE, FALSE);
          flush_projection (image);
          if (! output)
            output = gimp_filter_stack_get_graph (GIMP_FILTER_STACK (stack));
        }
      gimp_drawable_merge_filters_with_output (GIMP_DRAWABLE (layer), output);
      if (adjustment)
        {
          gimp_item_parasite_detach (GIMP_ITEM (layer), ADJUSTMENT_PARASITE_NAME, TRUE);
          if (hidden) gimp_item_set_visible (GIMP_ITEM (layer), FALSE, FALSE);
        }
      if (mask_output && ! disabled)
        {
          /* The mask is baked with the last live filter. Retire its version
           * too, so a stale contents tab cannot overwrite a later mask. */
          g_autofree gchar *version = g_uuid_string_random ();

          gimp_item_parasite_detach (GIMP_ITEM (layer), NC_FILTER_MASK, TRUE);
          attach_uid (GIMP_ITEM (layer), NC_FILTER_MASK_VERSION, version, TRUE);
        }
    }
  gimp_image_undo_group_end (image);

  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  r->doc->revision++;
  return TRUE;
}

/* A right-angle turn can transform a Smart Object's placement losslessly.
 * Respect every other content lock in the subtree, including group locks. */
static gboolean
orientation_content_locked (GimpItem *item)
{
  GimpContainer *children = gimp_viewable_get_children (GIMP_VIEWABLE (item));

  if (gimp_item_get_lock_content (item) && ! gimp_item_parasite_find (item, SMART_META) &&
      ! gimp_item_parasite_find (item, NC_FILL_META))
    return TRUE;
  if (children)
    for (gint i = 0; i < gimp_container_get_n_children (children); i++)
      if (orientation_content_locked (GIMP_ITEM (gimp_container_get_child_by_index (children, i))))
        return TRUE;
  return FALSE;
}

static gboolean
flip_layer_cmd (Request   *r,
                GimpLayer *layer)
{
  GimpItem            *target = GIMP_ITEM (layer);
  const gchar         *dir = optional_string (r->args, "direction", "horizontal");
  GimpOrientationType  orient;
  gint                 ox = 0, oy = 0, lw, lh;
  gdouble              axis;

  if (gimp_item_is_position_locked (target, NULL) ||
      parent_content_locked (target) || orientation_content_locked (target))
    return fail (r, "TARGET_LOCKED", "Layer content or position is locked", "layerId");
  gimp_item_get_offset (target, &ox, &oy);
  lw = gimp_item_get_width (target);
  lh = gimp_item_get_height (target);
  if (str_eq (dir, "horizontal"))
    {
      orient = GIMP_ORIENTATION_HORIZONTAL;
      axis = ox + lw * 0.5;
    }
  else if (str_eq (dir, "vertical"))
    {
      orient = GIMP_ORIENTATION_VERTICAL;
      axis = oy + lh * 0.5;
    }
  else
    return invalid (r, "direction");

  {
    GimpImage *image = r->doc->image;
    g_autoptr (GPtrArray) sources = orientation_targets (image, layer);

    if (sources->len) gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_TRANSFORM, "Flip layer");
    gimp_item_flip (target, gimp_get_user_context (image->gimp), orient, axis, FALSE);
    orient_sources (sources, dir);
    if (sources->len) gimp_image_undo_group_end (image);
  }
  r->doc->revision++;
  return TRUE;
}

static gboolean
rotate90_layer_cmd (Request   *r,
                    GimpLayer *layer)
{
  GimpItem         *target = GIMP_ITEM (layer);
  const gchar      *dir = optional_string (r->args, "direction", "cw");
  GimpRotationType  rot;
  gint              ox = 0, oy = 0, lw, lh;
  g_autoptr (GPtrArray) sources = NULL;

  if (gimp_item_is_position_locked (target, NULL) ||
      parent_content_locked (target) || orientation_content_locked (target))
    return fail (r, "TARGET_LOCKED", "Layer content or position is locked", "layerId");
  if (str_eq (dir, "cw"))
    rot = GIMP_ROTATE_DEGREES90;
  else if (str_eq (dir, "ccw"))
    rot = GIMP_ROTATE_DEGREES270;
  else if (str_eq (dir, "180"))
    rot = GIMP_ROTATE_DEGREES180;
  else
    return invalid (r, "direction");

  gimp_item_get_offset (target, &ox, &oy);
  lw = gimp_item_get_width (target);
  lh = gimp_item_get_height (target);
  sources = orientation_targets (r->doc->image, layer);
  gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_TRANSFORM, "Rotate layer");
  if (! GIMP_IS_GROUP_LAYER (layer) && ! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
    gimp_layer_add_alpha (layer);
  gimp_item_rotate (target, gimp_get_user_context (r->doc->image->gimp), rot,
                    ox + lw * 0.5, oy + lh * 0.5, FALSE);
  orient_sources (sources, dir);
  gimp_image_undo_group_end (r->doc->image);
  r->doc->revision++;
  return TRUE;
}

/* Clearing a layer mask hides the selected part of the layer. Erasing the
 * layer itself instead would destroy pixels even if the mask were removed. */
static void
clear_mask_pixels (GimpImage *image, GimpItem *target, const gchar *label)
{
  GimpFillOptions *options = gimp_fill_options_new (image->gimp, NULL, FALSE);
  GeglColor *black = gegl_color_new ("black");

  gimp_context_set_foreground (GIMP_CONTEXT (options), black);
  gimp_fill_options_set_style (options, GIMP_FILL_STYLE_FG_COLOR);
  gimp_drawable_edit_fill (GIMP_DRAWABLE (target), options, label);
  g_object_unref (black);
  g_object_unref (options);
}

static gboolean
clear_selection_pixels_cmd (Request   *r,
                            GimpLayer *layer)
{
  g_autoptr (GeglBuffer) before = NULL;
  GimpImage   *image = r->doc->image;
  GimpContext *context = gimp_get_user_context (image->gimp);
  GimpItem *target = json_object_has_member (r->args, "component")
                       ? component (r, layer) : GIMP_ITEM (layer);

  if (! target)
    return FALSE;
  if (GIMP_IS_LAYER_MASK (target))
    {
      if (gimp_next_target_locked (target))
        return fail (r, "TARGET_LOCKED", "Layer mask is locked", "component");
      if (! selection_hits_target (target, FALSE)) return TRUE;
      clear_mask_pixels (image, target, "Clear mask pixels");
      r->doc->revision++;
      return TRUE;
    }
  if (requires_rasterization (layer))
    return fail (r, "INVALID_TARGET", "Clearing pixels requires a raster layer", "layerId");
  if (gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
    return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");

  if (gimp_layer_is_alpha_locked (layer, NULL))
    return fail (r, "TARGET_LOCKED", "Unlock transparency before clearing pixels", "layerId");
  if (! selection_hits_target (target, TRUE)) return TRUE;

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Clear pixels");
  if (! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
    gimp_layer_add_alpha (layer);
  before = capture_shape_pixels (target);
  gimp_drawable_edit_clear (GIMP_DRAWABLE (layer), context);
  finish_shape_pixels (target, before);
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}

static gboolean
fill_layer_cmd (Request   *r,
                GimpLayer *layer)
{
  GeglBuffer *before;
  GimpImage       *image = r->doc->image;
  const gchar     *hex = optional_string (r->args, "colorHex", "#000000");
  gdouble          opacity = 1.0;
  GimpItem        *target = json_object_has_member (r->args, "component")
                            ? component (r, layer)
                            : GIMP_ITEM (layer);
  GimpFillOptions *options;
  GeglColor       *color;

  if (! target)
    return FALSE;
  if (target == GIMP_ITEM (layer) && requires_rasterization (layer))
    return fail (r, "INVALID_TARGET", "Fill requires a raster layer or layer mask", "layerId");
  if (gimp_next_target_locked (target))
    return fail (r, "TARGET_LOCKED", "Target content is locked", "layerId");
  if (! valid_hex (hex))
    return invalid (r, "colorHex");
  if (json_object_has_member (r->args, "opacity") &&
      (! get_number (r->args, "opacity", &opacity) || opacity < 0.0 || opacity > 1.0))
    return invalid (r, "opacity");
  if (! opacity || ! selection_hits_target (target, FALSE)) return TRUE;

  options = gimp_fill_options_new (image->gimp, NULL, FALSE);
  color = gegl_color_new (hex);
  gimp_context_set_foreground (GIMP_CONTEXT (options), color);
  gimp_context_set_opacity (GIMP_CONTEXT (options), opacity);
  g_object_unref (color);
  gimp_fill_options_set_style (options, GIMP_FILL_STYLE_FG_COLOR);
  before = begin_shape_edit (target, "Fill");
  gimp_drawable_edit_fill (GIMP_DRAWABLE (target), options, "Fill");
  end_shape_edit (target, before);
  g_object_unref (options);
  r->doc->revision++;
  return TRUE;
}

static gboolean
bucket_fill_cmd (Request   *r,
                 GimpLayer *layer)
{
  GeglBuffer *before;
  GimpImage       *image = r->doc->image;
  const gchar     *hex = optional_string (r->args, "colorHex", "#000000");
  gdouble          x, y, threshold = 24.0, opacity = 1.0;
  gboolean         sample_merged = FALSE, fill_transparent = TRUE;
  gint             ox = 0, oy = 0;
  GimpItem        *target = json_object_has_member (r->args, "component")
                            ? component (r, layer)
                            : GIMP_ITEM (layer);
  GimpFillOptions *options;
  GeglColor       *color;

  if (! target)
    return FALSE;
  if (target == GIMP_ITEM (layer) && requires_rasterization (layer))
    return fail (r, "INVALID_TARGET", "Paint Bucket requires a raster layer or layer mask", "layerId");
  if (gimp_next_target_locked (target))
    return fail (r, "TARGET_LOCKED", "Target content is locked", "layerId");
  if (! get_number (r->args, "x", &x) || ! get_number (r->args, "y", &y))
    return invalid (r, "x");
  if (! valid_hex (hex))
    return invalid (r, "colorHex");
  if (json_object_has_member (r->args, "threshold") &&
      (! get_number (r->args, "threshold", &threshold) || threshold < 0.0 || threshold > 255.0))
    return invalid (r, "threshold");
  if (json_object_has_member (r->args, "opacity") &&
      (! get_number (r->args, "opacity", &opacity) || opacity < 0.0 || opacity > 1.0))
    return invalid (r, "opacity");
  if (json_object_has_member (r->args, "sampleMerged") &&
      ! get_bool (r->args, "sampleMerged", &sample_merged))
    return invalid (r, "sampleMerged");
  if (json_object_has_member (r->args, "fillTransparent") &&
      ! get_bool (r->args, "fillTransparent", &fill_transparent))
    return invalid (r, "fillTransparent");

  gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
  options = gimp_fill_options_new (image->gimp, NULL, FALSE);
  color = gegl_color_new (hex);
  gimp_context_set_foreground (GIMP_CONTEXT (options), color);
  gimp_context_set_opacity (GIMP_CONTEXT (options), opacity);
  g_object_unref (color);
  gimp_fill_options_set_style (options, GIMP_FILL_STYLE_FG_COLOR);
  if (target != GIMP_ITEM (layer))
    sample_merged = FALSE;
  {
    gint64 gap = 0, grow = 0;
    if ((json_object_has_member (r->args, "gap") && !get_int (r->args, "gap", &gap)) ||
        (json_object_has_member (r->args, "grow") && !get_int (r->args, "grow", &grow)) ||
        gap < 0 || gap > 32 || grow < 0 || grow > 32)
      {
        g_object_unref (options);
        return invalid (r, "gap");
      }
    if (! opacity || ! selection_hits_target (target, FALSE))
      {
        g_object_unref (options);
        return TRUE;
      }
    if (gap || grow)
      {
        gboolean ok = fill_line_art (r, GIMP_DRAWABLE (target), options,
          sample_merged ? GIMP_PICKABLE (image) : GIMP_PICKABLE (target),
          sample_merged ? x : x-ox, sample_merged ? y : y-oy,
          sample_merged ? ox : 0, sample_merged ? oy : 0, fill_transparent, threshold / 255.0, gap, grow);
        g_object_unref (options);
        return ok;
      }
  }
  before = begin_shape_edit (target, "Bucket Fill");
  gimp_drawable_bucket_fill (GIMP_DRAWABLE (target), options,
                             fill_transparent, GIMP_SELECT_CRITERION_COMPOSITE,
                             threshold / 255.0, sample_merged, FALSE,
                             sample_merged ? x : (x - ox),
                             sample_merged ? y : (y - oy));
  end_shape_edit (target, before);
  g_object_unref (options);
  r->doc->revision++;
  return TRUE;
}

typedef struct
{
  gdouble offset;
  gdouble r, g, b, a;
} GradStopSpec;

static gint
cmp_grad_stop (gconstpointer a,
               gconstpointer b)
{
  const GradStopSpec *sa = a;
  const GradStopSpec *sb = b;
  return (sa->offset < sb->offset) ? -1 : (sa->offset > sb->offset) ? 1 : 0;
}

static gboolean
gradient_cmd (Request   *r,
              GimpLayer *layer)
{
  GimpImage        *image = r->doc->image;
  GimpContext      *context = gimp_get_user_context (image->gimp);
  const gchar      *fg_hex = optional_string (r->args, "fgHex", "#000000");
  const gchar      *bg_hex = optional_string (r->args, "bgHex", "#ffffff");
  const gchar      *shape_str = optional_string (r->args, "shape", "linear");
  const gchar      *mode_str = optional_string (r->args, "mode", "fg-bg");
  const gchar      *target_str = json_object_has_member (r->args, "target")
                                 ? get_string (r->args, "target")
                                 : optional_string (r->args, "component", "layer");
  gdouble           sx, sy, ex, ey, opacity = 1.0;
  gboolean          reverse = FALSE;
  gboolean          to_mask = FALSE;
  gint              ox = 0, oy = 0;
  GimpGradientType  gtype = GIMP_GRADIENT_LINEAR;
  GimpGradient     *grad;
  GimpDrawable     *drawable;
  JsonNode         *stops_node = json_object_get_member (r->args, "stops");

  if (! target_str || (! str_eq (target_str, "layer") && ! str_eq (target_str, "mask")))
    return invalid (r, "target");
  to_mask = str_eq (target_str, "mask");

  if (! to_mask && requires_rasterization (layer))
    return fail (r, "INVALID_TARGET", "Gradient requires a raster layer (or target='mask')", "layerId");
  if (to_mask ? gimp_next_mask_locked (layer) : gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
    return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
  if (! get_number (r->args, "startX", &sx) || ! get_number (r->args, "startY", &sy) ||
      ! get_number (r->args, "endX", &ex) || ! get_number (r->args, "endY", &ey))
    return invalid (r, "startX");
  if (! valid_hex (fg_hex))
    return invalid (r, "fgHex");
  if (! valid_hex (bg_hex))
    return invalid (r, "bgHex");
  if (json_object_has_member (r->args, "opacity") &&
      (! get_number (r->args, "opacity", &opacity) || opacity < 0.0 || opacity > 1.0))
    return invalid (r, "opacity");
  if (json_object_has_member (r->args, "reverse") &&
      ! get_bool (r->args, "reverse", &reverse))
    return invalid (r, "reverse");

  if (str_eq (shape_str, "linear"))
    gtype = GIMP_GRADIENT_LINEAR;
  else if (str_eq (shape_str, "radial"))
    gtype = GIMP_GRADIENT_RADIAL;
  else if (str_eq (shape_str, "bilinear"))
    gtype = GIMP_GRADIENT_BILINEAR;
  else if (str_eq (shape_str, "conical"))
    gtype = GIMP_GRADIENT_CONICAL_SYMMETRIC;
  else
    return invalid (r, "shape");

  grad = GIMP_GRADIENT (gimp_gradient_new (context, "NeuralChroma Gradient"));
  if (stops_node && ! JSON_NODE_HOLDS_NULL (stops_node))
    {
      JsonArray    *arr;
      guint         len, i;
      GradStopSpec  stops[64];
      gint          ns = 0;

      if (! JSON_NODE_HOLDS_ARRAY (stops_node))
        {
          g_clear_object (&grad);
          return invalid (r, "stops");
        }
      arr = json_node_get_array (stops_node);
      len = json_array_get_length (arr);
      if (len < 2 || len > 64)
        {
          g_clear_object (&grad);
          return invalid (r, "stops");
        }
      for (i = 0; i < len; i++)
        {
          JsonNode    *sn = json_array_get_element (arr, i);
          JsonObject  *so;
          const gchar *col;
          gdouble      off = (gdouble) i / (len - 1);
          gdouble      op = 1.0;

          if (! JSON_NODE_HOLDS_OBJECT (sn))
            {
              g_clear_object (&grad);
              return invalid (r, "stops");
            }
          so = json_node_get_object (sn);
          col = optional_string (so, "color", "#ffffff");
          if (! valid_hex (col))
            {
              g_clear_object (&grad);
              return invalid (r, "stops");
            }
          get_number (so, "offset", &off);
          get_number (so, "opacity", &op);
          stops[ns].offset = CLAMP (off, 0.0, 1.0);
          parse_hex_rgb (col, &stops[ns].r, &stops[ns].g, &stops[ns].b);
          stops[ns].a = CLAMP (op, 0.0, 1.0);
          ns++;
        }
      qsort (stops, ns, sizeof (GradStopSpec), cmp_grad_stop);
      stops[0].offset = 0.0;
      stops[ns - 1].offset = 1.0;

      if (grad)
        {
          GimpGradientSegment *head = NULL, *tail = NULL;
          gint                 k;

          for (k = 0; k < ns - 1; k++)
            {
              GimpGradientSegment *seg;
              gdouble              l = stops[k].offset;
              gdouble              rv = stops[k + 1].offset;
              GeglColor           *cl, *cr;

              if (rv - l < 1e-6 && k < ns - 2)
                continue;
              seg = gimp_gradient_segment_new ();
              seg->left = l;
              seg->right = rv;
              seg->middle = (l + rv) * 0.5;
              seg->left_color_type = GIMP_GRADIENT_COLOR_FIXED;
              seg->right_color_type = GIMP_GRADIENT_COLOR_FIXED;
              cl = gegl_color_new ("#000000");
              gegl_color_set_rgba (cl, stops[k].r, stops[k].g, stops[k].b, stops[k].a);
              cr = gegl_color_new ("#000000");
              gegl_color_set_rgba (cr, stops[k + 1].r, stops[k + 1].g, stops[k + 1].b, stops[k + 1].a);
              g_clear_object (&seg->left_color);
              g_clear_object (&seg->right_color);
              seg->left_color = cl;
              seg->right_color = cr;
              if (! head)
                head = tail = seg;
              else
                {
                  tail->next = seg;
                  seg->prev = tail;
                  tail = seg;
                }
            }
          if (head)
            {
              gimp_gradient_segments_free (grad->segments);
              grad->segments = head;
            }
        }
    }
  else
    {
      GeglColor *c_left = gegl_color_new (fg_hex);
      GeglColor *c_right;
      if (str_eq (mode_str, "fg-transparent"))
        {
          gdouble rgba[4] = { 0, 0, 0, 0 };
          c_right = gegl_color_new (fg_hex);
          gegl_color_get_rgba (c_right, &rgba[0], &rgba[1], &rgba[2], &rgba[3]);
          gegl_color_set_rgba (c_right, rgba[0], rgba[1], rgba[2], 0.0);
        }
      else
        c_right = gegl_color_new (bg_hex);

      if (grad && grad->segments)
        {
          grad->segments->left_color_type = GIMP_GRADIENT_COLOR_FIXED;
          grad->segments->right_color_type = GIMP_GRADIENT_COLOR_FIXED;
          g_clear_object (&grad->segments->left_color);
          g_clear_object (&grad->segments->right_color);
          grad->segments->left_color = c_left;
          grad->segments->right_color = c_right;
        }
      else
        {
          g_object_unref (c_left);
          g_object_unref (c_right);
        }
    }

  if (! opacity || ! selection_hits_target (GIMP_ITEM (layer), FALSE))
    {
      g_clear_object (&grad);
      return TRUE;
    }
  gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
  if (to_mask)
    {
      GimpLayerMask *mask = gimp_layer_get_mask (layer);
      gboolean       created_mask = FALSE;
      if (! mask)
        {
          GError *error = NULL;
          gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_MASK, "Gradient on mask");
          mask = gimp_layer_create_mask (layer, GIMP_ADD_MASK_WHITE, NULL);
          if (! mask || ! gimp_layer_add_mask (layer, mask, FALSE, TRUE, &error))
            {
              g_clear_object (&mask);
              g_clear_object (&grad);
              gimp_image_undo_group_end (image);
              return native_error (r, error, "layerId");
            }
          created_mask = TRUE;
        }
      drawable = GIMP_DRAWABLE (mask);
      gimp_drawable_gradient (drawable, context, grad,
                              GEGL_DISTANCE_METRIC_EUCLIDEAN, GIMP_LAYER_MODE_NORMAL,
                              gtype, opacity, 0.0, GIMP_REPEAT_NONE, reverse,
                              GIMP_GRADIENT_BLEND_RGB_PERCEPTUAL, FALSE, 3, 0.2, TRUE,
                              sx - ox, sy - oy, ex - ox, ey - oy, NULL);
      if (created_mask)
        gimp_image_undo_group_end (image);
    }
  else
    {
      g_autoptr (GeglBuffer) before = capture_shape_pixels (GIMP_ITEM (layer));

      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Gradient");
      if (! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
        gimp_layer_add_alpha (layer);
      drawable = GIMP_DRAWABLE (layer);
      gimp_drawable_gradient (drawable, context, grad,
                              GEGL_DISTANCE_METRIC_EUCLIDEAN, GIMP_LAYER_MODE_NORMAL,
                              gtype, opacity, 0.0, GIMP_REPEAT_NONE, reverse,
                              GIMP_GRADIENT_BLEND_RGB_PERCEPTUAL, FALSE, 3, 0.2, TRUE,
                              sx - ox, sy - oy, ex - ox, ey - oy, NULL);
      finish_shape_pixels (GIMP_ITEM (layer), before);
      gimp_image_undo_group_end (image);
    }

  g_clear_object (&grad);
  r->doc->revision++;
  return TRUE;
}

static GeglBuffer *
extract_masked_rgba (GimpImage     *image,
                     GimpItem      *target,
                     GeglRectangle *out_rect,
                     const Babl    *format)
{
  GimpChannel *selection = gimp_image_get_mask (image);
  gboolean     has_sel = ! gimp_channel_is_empty (selection);
  gboolean     as_mask = target && GIMP_IS_LAYER_MASK (target);
  gint         x = 0, y = 0, w = gimp_image_get_width (image), h = gimp_image_get_height (image);
  GeglBuffer  *src_buf;
  gint         src_ox = 0, src_oy = 0;
  GeglBuffer  *pixels;
  GeglRectangle src_r;

  if (has_sel)
    {
      gint sx, sy, sw, sh;
      if (! gimp_item_bounds (GIMP_ITEM (selection), &sx, &sy, &sw, &sh) || sw < 1 || sh < 1)
        return NULL;
      x = sx;
      y = sy;
      w = sw;
      h = sh;
    }
  else if (target)
    {
      gimp_item_get_offset (target, &x, &y);
      w = gimp_item_get_width (target);
      h = gimp_item_get_height (target);
    }

  if (w < 1 || h < 1)
    return NULL;

  if (! target)
    {
      GimpProjection *proj = gimp_image_get_projection (image);
      gimp_pickable_flush (GIMP_PICKABLE (proj));
      src_buf = gimp_pickable_get_buffer (GIMP_PICKABLE (proj));
    }
  else
    {
      gimp_item_get_offset (target, &src_ox, &src_oy);
      src_buf = gimp_drawable_get_buffer (GIMP_DRAWABLE (target));
      if (has_sel && ! gegl_rectangle_intersect (NULL, GEGL_RECTANGLE (x, y, w, h),
                                                 GEGL_RECTANGLE (src_ox, src_oy,
                                                                 gimp_item_get_width (target),
                                                                 gimp_item_get_height (target))))
        return NULL;
    }

  *out_rect = *GEGL_RECTANGLE (x, y, w, h);
  src_r = *GEGL_RECTANGLE (x - src_ox, y - src_oy, w, h);
  pixels = gegl_buffer_new (GEGL_RECTANGLE (0, 0, w, h), format);
  if (has_sel || as_mask)
    {
      /* Apply fractional coverage before quantization. Keep the working
       * pixels and the selection aligned even across offset tile edges. */
      const Babl         *rgba = babl_format_with_space ("R'G'B'A float", format);
      GeglBufferIterator *iter;
      gint                src, mask = -1;
      gboolean            covered = FALSE;

      iter = gegl_buffer_iterator_new (pixels, NULL, 0, rgba,
                                       GEGL_ACCESS_WRITE, GEGL_ABYSS_NONE, 3);
      src = gegl_buffer_iterator_add (iter, src_buf, &src_r, 0,
                                      as_mask ? babl_format ("YA float") : rgba,
                                      GEGL_ACCESS_READ, GEGL_ABYSS_NONE);
      if (has_sel)
        mask = gegl_buffer_iterator_add (iter, gimp_drawable_get_buffer (GIMP_DRAWABLE (selection)),
                                         out_rect, 0, babl_format ("Y float"),
                                         GEGL_ACCESS_READ, GEGL_ABYSS_NONE);
      while (gegl_buffer_iterator_next (iter))
        {
          gfloat       *dest = iter->items[0].data;
          const gfloat *source = iter->items[src].data;
          const gfloat *coverage = has_sel ? iter->items[mask].data : NULL;

          if (! as_mask)
            memcpy (dest, source, iter->length * 4 * sizeof (gfloat));
          for (gint i = 0; i < iter->length; i++)
            {
              if (as_mask)
                {
                  /* Coverage is already the intended gray sample. */
                  dest[4*i] = dest[4*i+1] = dest[4*i+2] = source[2*i];
                  dest[4*i+3] = source[2*i+1];
                }
              if (coverage) dest[4 * i + 3] *= coverage[i];
              covered |= dest[4 * i + 3] > 0.0f;
            }
        }
      /* A selection can intersect the layer's bounds and still cover only
       * transparent pixels. Fail before writing a PNG or starting an undo. */
      if (! covered)
        {
          g_object_unref (pixels);
          return NULL;
        }
    }
  else
    gegl_buffer_copy (src_buf, &src_r, GEGL_ABYSS_NONE, pixels, gegl_buffer_get_extent (pixels));
  return pixels;
}

static gboolean
layer_via_copy_cmd (Request   *r,
                    GimpLayer *layer)
{
  GimpImage     *image = r->doc->image;
  GimpChannel   *selection = gimp_image_get_mask (image);
  gboolean       cut = FALSE;
  GeglRectangle  rect;
  g_autoptr (GeglBuffer) pixels = NULL;
  GimpLayer     *copy;
  GimpLayer     *parent;
  gint           idx;
  g_autofree gchar *name = NULL;

  if (json_object_has_member (r->args, "cut") && ! get_bool (r->args, "cut", &cut))
    return invalid (r, "cut");
  if (gimp_channel_is_empty (selection))
    {
      if (cut)
        return fail (r, "NO_SELECTION", "Layer via Cut requires an active selection", "selection");
      return add_layer (r, layer);
    }
  if (cut && requires_rasterization (layer))
    return fail (r, "INVALID_TARGET", "Layer via Cut requires a raster layer", "layerId");
  if (cut && gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
    return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");

  if (cut && gimp_layer_is_alpha_locked (layer, NULL))
    return fail (r, "TARGET_LOCKED", "Unlock transparency before cutting pixels", "layerId");

  pixels = extract_masked_rgba (image, GIMP_ITEM (layer), &rect, gimp_image_get_layer_format (image, TRUE));
  if (! pixels)
    return fail (r, "NO_SELECTION", "The selection contains no pixels on this layer", "selection");

  parent = gimp_layer_get_parent (layer);
  idx = gimp_item_get_index (GIMP_ITEM (layer));
  name = g_strdup_printf ("%s %s", gimp_object_get_name (layer), cut ? "Cut" : "Copy");

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD,
                               cut ? "Layer via Cut" : "Layer via Copy");
  copy = gimp_layer_new (image, rect.width, rect.height,
                         gimp_image_get_layer_format (image, TRUE),
                         name, 1.0, GIMP_LAYER_MODE_NORMAL);
  gegl_buffer_copy (pixels, NULL, GEGL_ABYSS_NONE,
                    gimp_drawable_get_buffer (GIMP_DRAWABLE (copy)), NULL);
  gimp_item_set_offset (GIMP_ITEM (copy), rect.x, rect.y);
  if (! gimp_image_add_layer (image, copy, parent, idx, TRUE))
    {
      g_object_unref (copy);
      gimp_image_undo_group_end (image);
      return fail (r, "FAILED", "Could not insert copied layer", "layerId");
    }
  if (cut)
    {
      g_autoptr (GeglBuffer) before = capture_shape_pixels (GIMP_ITEM (layer));

      if (! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
        gimp_layer_add_alpha (layer);
      gimp_drawable_edit_clear (GIMP_DRAWABLE (layer), gimp_get_user_context (image->gimp));
      finish_shape_pixels (GIMP_ITEM (layer), before);
    }
  gimp_image_undo_group_end (image);

  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (copy)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
copy_to_png_cmd (Request *r)
{
  GimpImage     *image = r->doc->image;
  const gchar   *path = get_string (r->args, "path");
  gboolean       merged = FALSE, cut = FALSE;
  gboolean       preserve = FALSE;
  GimpItem      *target = NULL;
  gint           depth;
  GimpLayer     *layer = NULL;
  GeglRectangle  rect;
  g_autoptr (GeglBuffer) pixels = NULL;
  GError        *error = NULL;

  if (! path || ! g_path_is_absolute (path))
    return invalid (r, "path");
  if (json_object_has_member (r->args, "merged") && ! get_bool (r->args, "merged", &merged))
    return invalid (r, "merged");
  if (json_object_has_member (r->args, "cut") && ! get_bool (r->args, "cut", &cut))
    return invalid (r, "cut");
  if (json_object_has_member (r->args, "preserveDepth") &&
      ! get_bool (r->args, "preserveDepth", &preserve))
    return invalid (r, "preserveDepth");
  if (! merged && json_object_has_member (r->args, "layerId"))
    {
      layer = lookup_layer (r, "layerId");
      if (! layer)
        return FALSE;
      target = json_object_has_member (r->args, "component")
                 ? component (r, layer) : GIMP_ITEM (layer);
      if (! target)
        return FALSE;
    }
  else if (json_object_has_member (r->args, "component"))
    return invalid (r, "component");
  if (cut && (! target || requires_rasterization (target)))
    return fail (r, "INVALID_TARGET", "Cut requires an unlocked raster layer", "layerId");
  if (cut && gimp_next_target_locked (target))
    return fail (r, "TARGET_LOCKED", "Layer or mask content is locked", "layerId");

  if (cut && GIMP_IS_LAYER (target) && gimp_layer_is_alpha_locked (layer, NULL))
    return fail (r, "TARGET_LOCKED", "Unlock transparency before cutting pixels", "layerId");

  /* Match the deep PNG paste path. PNG carries at most 16 bits per
   * channel, even for floating-point or 32-bit documents. */
  depth = preserve && gimp_image_get_component_type (image) != GIMP_COMPONENT_TYPE_U8 ? 16 : 8;
  pixels = extract_masked_rgba (image, target, &rect,
                                babl_format (depth == 16 ? "R'G'B'A u16" : "R'G'B'A u8"));
  if (! pixels)
    return fail (r, "FAILED", "Nothing to copy in active region", "document");

  if (! gimp_next_save_layer_pixels (image, pixels, path, depth, NULL, &error))
    return native_error (r, error, "path");

  if (cut && GIMP_IS_LAYER_MASK (target))
    {
      clear_mask_pixels (image, target, "Cut mask pixels");
      r->doc->revision++;
    }
  else if (cut)
    {
      g_autoptr (GeglBuffer) before = capture_shape_pixels (GIMP_ITEM (layer));

      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Cut pixels");
      if (! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
        gimp_layer_add_alpha (layer);
      gimp_drawable_edit_clear (GIMP_DRAWABLE (layer), gimp_get_user_context (image->gimp));
      finish_shape_pixels (GIMP_ITEM (layer), before);
      gimp_image_undo_group_end (image);
      r->doc->revision++;
    }

  set_rect (r->data, rect.x, rect.y, rect.width, rect.height);
  json_object_set_string_member (r->data, "path", path);
  return TRUE;
}

static gboolean
paste_png_layer_cmd (Request *r)
{
  GimpImage   *image = r->doc->image;
  const gchar *path = get_string (r->args, "path");
  const gchar *name = optional_string (r->args, "name", "Pasted Layer");
  const gchar *icc_path = optional_string (r->args, "iccPath", NULL);
  g_autoptr (GimpColorProfile) src_profile = NULL;
  GdkPixbuf   *pixbuf;
  GimpLayer   *layer;
  GimpLayer   *parent = NULL;
  gint         position = 0;
  GError      *error = NULL;
  gint         x, y;
  gboolean     raw = FALSE;
  const gchar *mask_mode = optional_string (r->args, "maskMode", "none");
  gboolean     masked = ! str_eq (mask_mode, "none");
  GimpChannel *selection = gimp_image_get_mask (image);
  gint         sx, sy, sw, sh;

  JsonNode *rig_node = json_object_get_member (r->args,"warpRig");
  JsonObject *rig = rig_node && JSON_NODE_HOLDS_OBJECT (rig_node) ? json_node_get_object (rig_node) : NULL;
  GimpLayer *rig_source = NULL;
  if (rig)
    {
      JsonNode *pins = json_object_get_member (rig,"pins");
      gdouble stiffness;
      rig_source = find_layer (image,get_string (rig,"sourceId"));
      if (! rig_source || ! pins || ! JSON_NODE_HOLDS_ARRAY (pins) ||
          json_array_get_length (json_node_get_array (pins)) < 2 ||
          json_array_get_length (json_node_get_array (pins)) > 32 ||
          ! get_number (rig,"stiffness",&stiffness) || stiffness < 0.3 || stiffness > 3)
        return invalid (r,"warpRig");
    }
  if (masked && ! str_eq (mask_mode, "inside") && ! str_eq (mask_mode, "outside"))
    return invalid (r, "maskMode");
  if (masked && (gimp_channel_is_empty (selection) ||
                 ! gimp_item_bounds (GIMP_ITEM (selection), &sx, &sy, &sw, &sh)))
    return fail (r, "NO_SELECTION", "Select an area before pasting", "selection");

  if (! path || ! g_path_is_absolute (path))
    return invalid (r, "path");
  if (! valid_name (name))
    return invalid (r, "name");
  if (json_object_has_member (r->args, "iccPath"))
    {
      if (! icc_path || ! g_path_is_absolute (icc_path))
        return invalid (r, "iccPath");
      {
        g_autoptr (GFile) icc_file = g_file_new_for_path (icc_path);
        src_profile = gimp_color_profile_new_from_file (icc_file, &error);
        if (! src_profile)
          return native_error (r, error, "iccPath");
      }
    }
  if ((json_object_has_member (r->args, "parentId") || json_object_has_member (r->args, "position")) &&
      ! layer_destination (r, NULL, &parent, &position))
    return FALSE;

  if (json_object_has_member (r->args, "raw") && ! get_bool (r->args, "raw", &raw))
    return invalid (r, "raw");
  if (raw || src_profile != NULL || is_deep_png (path))
    {
      g_autoptr (GeglBuffer) decoded = NULL;
      const Babl            *target = gimp_image_get_layer_format (image, TRUE);

      if (raw)
        {
          g_autofree guchar *pixels = NULL;
          const Babl *format;
          gint        w, h;

          if (! read_raw_rgba (r, path, &format, &pixels, &w, &h))
            return FALSE;
          /* Convert with babl just as in replacePixels. A separate perceptual
           * profile conversion from non-linear float can clip HDR to 1.0. */
          decoded = gegl_buffer_new (GEGL_RECTANGLE (0, 0, w, h), target);
          gegl_buffer_set (decoded, NULL, 0, format, pixels, GEGL_AUTO_ROWSTRIDE);
        }
      else
        {
          decoded = gimp_next_load_patch_png (path, NULL, &error);
          if (! decoded)
            return native_error (r, error, "path");
        }
      if (! src_profile && gegl_buffer_get_format (decoded) == target)
        {
          /* A profile round trip can change the low bits even between
           * identical sRGB formats. Raw input is also already converted. */
          layer = gimp_layer_new (image, gegl_buffer_get_width (decoded),
                                  gegl_buffer_get_height (decoded), target,
                                  name, 1.0, GIMP_LAYER_MODE_NORMAL);
          if (layer)
            gegl_buffer_copy (decoded, NULL, GEGL_ABYSS_NONE,
                              gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)), NULL);
        }
      else
        layer = gimp_layer_new_from_gegl_buffer (decoded, image, target,
                                                name, 1.0, GIMP_LAYER_MODE_NORMAL,
                                                src_profile);
    }
  else
    {
      pixbuf = gdk_pixbuf_new_from_file (path, &error);
      if (! pixbuf)
        return native_error (r, error, "path");
      layer = gimp_layer_new_from_pixbuf (pixbuf, image,
                                          gimp_image_get_layer_format (image, TRUE),
                                          name, 1.0, GIMP_LAYER_MODE_NORMAL);
      g_object_unref (pixbuf);
    }
  if (! layer)
    return fail (r, "FAILED", "Could not create layer from image", "path");

  x = (gimp_image_get_width (image) - gimp_item_get_width (GIMP_ITEM (layer))) / 2;
  y = (gimp_image_get_height (image) - gimp_item_get_height (GIMP_ITEM (layer))) / 2;
  if (masked)
    {
      x = sx + (sw - gimp_item_get_width (GIMP_ITEM (layer))) / 2;
      y = sy + (sh - gimp_item_get_height (GIMP_ITEM (layer))) / 2;
    }
  if (! optional_offset (r->args, "x", &x) || ! optional_offset (r->args, "y", &y))
    {
      g_object_unref (layer);
      return invalid (r, "x");
    }
  gimp_item_set_offset (GIMP_ITEM (layer), x, y);
  if (rig)
    {
      json_object_set_int_member (rig,"tattoo",gimp_item_get_tattoo (GIMP_ITEM (rig_source)));
      attach_parasite_json (GIMP_ITEM (layer),"nc-warp-rig-v1",rig,FALSE);
    }
  if (masked)
    {
      GimpLayerMask *mask = gimp_layer_create_mask (layer, GIMP_ADD_MASK_SELECTION, NULL);
      if (mask && str_eq (mask_mode, "outside"))
        gimp_channel_invert (GIMP_CHANNEL (mask), FALSE);
      if (! mask || ! gimp_layer_add_mask (layer, mask, FALSE, FALSE, &error))
        {
          g_clear_object (&mask);
          g_object_unref (layer);
          return native_error (r, error, "maskMode");
        }
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Paste Special");
    }
  if (! gimp_image_add_layer (image, layer, parent, position, TRUE))
    {
      g_object_unref (layer);
      if (masked) gimp_image_undo_group_end (image);
      return fail (r, "FAILED", "Could not add pasted layer", "path");
    }
  if (masked)
    {
      remember_selection (r->doc, selection);
      gimp_channel_clear (selection, NULL, TRUE);
      gimp_image_undo_group_end (image);
    }

  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
set_resolution (Request *r)
{
  gdouble x, y;
  gboolean changed;

  if (! read_resolution (r, &x, &y, &changed)) return FALSE;
  if (changed)
    {
      gimp_image_set_resolution (r->doc->image, x, y);
      r->doc->revision++;
    }
  return snapshot (r);
}

static gboolean
session_ping (Request *r)
{
  json_object_set_boolean_member (r->data, "pong", TRUE);
  json_object_set_int_member (r->data, "protocol", 1);
  json_object_set_string_member (r->data, "gimpVersion", GIMP_VERSION);
  return TRUE;
}

static gboolean
session_documents (Request *r)
{
  JsonArray      *arr = json_array_new ();
  GHashTableIter  iter;
  gpointer        key, val;

  g_hash_table_iter_init (&iter, r->worker->documents);
  while (g_hash_table_iter_next (&iter, &key, &val))
    {
      Document      *doc = val;
      GimpImage     *img = doc->image;
      GimpContainer *layers = gimp_image_get_layers (img);
      JsonObject    *entry = json_object_new ();

      json_object_set_string_member (entry, "document", doc->id);
      json_object_set_int_member (entry, "incarnation", (gint64) doc->incarnation);
      json_object_set_string_member (entry, "name", doc->name ? doc->name : "Untitled");
      if (doc->path)
        json_object_set_string_member (entry, "path", doc->path);
      else
        json_object_set_null_member (entry, "path");
      json_object_set_int_member (entry, "width", gimp_image_get_width (img));
      json_object_set_int_member (entry, "height", gimp_image_get_height (img));
      json_object_set_int_member (entry, "revision", (gint64) doc->revision);
      json_object_set_int_member (entry, "layerCount",
                                  layers ? gimp_container_get_n_children (layers) : 0);
      json_array_add_object_element (arr, entry);
    }
  json_object_set_array_member (r->data, "documents", arr);
  json_object_set_int_member (r->data, "count", json_array_get_length (arr));
  return TRUE;
}

static gboolean
close_document (Request *r)
{
  gboolean reject_if_busy = FALSE;
  if (json_object_has_member (r->args, "rejectIfBusy") &&
      ! get_bool (r->args, "rejectIfBusy", &reject_if_busy))
    return invalid (r, "rejectIfBusy");
  if (reject_if_busy && r->doc->interaction)
    return fail (r, "BUSY_INTERACTION", "Finish the active interaction first", NULL);
  cancel_interaction (r->doc);
  json_object_set_boolean_member (r->data, "closed", TRUE);
  return TRUE;
}

static gboolean
layer_command (Request *r)
{
  Document    *doc = r->doc;
  const gchar *cmd = r->command;
  GimpLayer   *layer;

  /* Commit restoration belongs to run_with_damage, including invalid targets. */
  if (str_eq (cmd, "layer.setMode"))
    {
      gboolean restore = FALSE;

      if (json_object_has_member (r->args, "restorePreview") &&
          ! get_bool (r->args, "restorePreview", &restore))
        return invalid (r, "restorePreview");
      if (restore)
        {
          /* Late pointer leave after undo is a no-op, even if its layer is gone. */
          if (doc->mode_preview_baselines && g_hash_table_size (doc->mode_preview_baselines))
            {
              clear_mode_preview_baselines (doc, TRUE);
              json_object_set_boolean_member (r->data, "restoredPreview", TRUE);
              doc->revision++;
            }
          return TRUE;
        }
    }
  if (str_eq (cmd, "layer.placeLinked"))
    return link_asset (r, NULL);
  if (str_eq (cmd, "layer.create"))
    return add_layer (r, NULL);
  if (str_eq (cmd, "text.create"))
    return change_text (r, NULL);
  if ((str_eq (cmd, "layer.duplicate") || str_eq (cmd, "layer.delete") ||
       str_eq (cmd, "layer.setMode") || str_eq (cmd, "layer.translate") ||
       str_eq (cmd, "opacity.begin")) &&
      json_object_has_member (r->args, "layerIds") &&
      (! json_object_has_member (r->args, "layerId") ||
       json_node_is_null (json_object_get_member (r->args, "layerId"))))
    {
      layer = NULL;
    }
  else
    {
      layer = lookup_layer (r, "layerId");
      if (! layer)
        return FALSE;
    }
  if (str_eq (cmd, "layer.exportPng"))
    return export_layer_png_cmd (r, layer);
  if (str_eq (cmd, "layer.setClipping"))
    return set_clipping_cmd (r, layer);
  if (str_eq (cmd, "layer.replacePixels"))
    return replace_layer_pixels_cmd (r, layer);
  if (str_eq (cmd, "layer.setAiRecipe"))
    return set_ai_recipe_cmd (r, layer);
  if (str_eq (cmd, "layer.applyLut"))
    return apply_lut_cmd (r, layer);
  if (str_eq (cmd, "layer.applyStyle"))
    return apply_style_cmd (r, layer);
  if (str_eq (cmd, "mask.fromPng"))
    return mask_from_png_cmd (r, layer);
  if (str_eq (cmd, "layer.mergeDown"))
    return merge_down_cmd (r, layer);
  if (str_eq (cmd, "layer.ungroup"))
    return ungroup_layer_cmd (r, layer);
  if (str_eq (cmd, "layer.rasterize"))
    return rasterize_layer_cmd (r, layer);
  if (str_eq (cmd, "layer.flip"))
    return flip_layer_cmd (r, layer);
  if (str_eq (cmd, "layer.rotate90"))
    return rotate90_layer_cmd (r, layer);
  if (str_eq (cmd, "layer.viaCopy"))
    return layer_via_copy_cmd (r, layer);
  if (str_eq (cmd, "layer.fill"))
    return fill_layer_cmd (r, layer);
  if (str_eq (cmd, "select.clearPixels"))
    return clear_selection_pixels_cmd (r, layer);
  if (str_eq (cmd, "paint.bucketFill"))
    return bucket_fill_cmd (r, layer);
  if (str_eq (cmd, "paint.gradient"))
    return gradient_cmd (r, layer);
  if (str_eq (cmd, "layer.setTransform"))
    return set_transform (r, layer);
  if (str_eq (cmd, "layer.repairLink"))
    return link_asset (r, layer);
  if (str_eq (cmd, "text.update"))
    return change_text (r, layer);
  if (str_eq (cmd, "select.maskBackground"))
    return mask_background (r, layer);
  if (str_eq (cmd, "opacity.begin"))
    {
      GPtrArray *targets = resolve_target_layers (r, layer, FALSE);
      GimpLayer *primary = NULL;
      guint      i;

      if (! targets)
        return FALSE;
      /* When layerIds is provided, only pick `layer` as primary if it is a member of `targets`
       * so an unrelated layerId can never be mutated alongside or instead of layerIds.
       */
      if (layer)
        {
          for (i = 0; i < targets->len; i++)
            {
              if (g_ptr_array_index (targets, i) == layer)
                {
                  primary = layer;
                  break;
                }
            }
        }
      if (! primary)
        primary = g_ptr_array_index (targets, 0);
      doc->opacity_layer = primary;
      doc->baseline = gimp_layer_get_opacity (primary);
      doc->opacity_updated = FALSE;
      doc->opacity = gimp_next_opacity_begin (primary);
      clear_opacity_targets (doc, FALSE);
      if (targets->len > 1)
        {
          doc->opacity_targets = g_array_new (FALSE, FALSE, sizeof (OpacityTarget));
          for (i = 0; i < targets->len; i++)
            {
              GimpLayer *l = g_ptr_array_index (targets, i);
              if (l != primary)
                {
                  OpacityTarget t;
                  t.layer = g_object_ref (l);
                  t.baseline = gimp_layer_get_opacity (l);
                  g_array_append_val (doc->opacity_targets, t);
                }
            }
        }
      g_ptr_array_unref (targets);
      start_interaction (r, "gestureId", "gesture");
      json_object_set_double_member (r->data, "baseline", doc->baseline);
      return TRUE;
    }
  if (str_eq (cmd, "paint.begin"))
    return paint_begin (r, layer);
  if (str_eq (cmd, "filter.previewBegin"))
    {
      const gchar  *comp = optional_string (r->args, "component", "layer");
      GimpDrawable *target_drawable = GIMP_DRAWABLE (layer);

      if (! comp || (! str_eq (comp, "layer") && ! str_eq (comp, "mask")))
        return invalid (r, "component");
      if (str_eq (comp, "mask"))
        {
          GimpLayerMask *mask = gimp_layer_get_mask (layer);
          if (! mask)
            return fail (r, "INVALID_TARGET", "Layer has no mask", "component");
          if (gimp_next_mask_locked (layer))
            return fail (r, "TARGET_LOCKED", "Mask or owning layer content is locked", "layerId");
          target_drawable = GIMP_DRAWABLE (mask);
        }
      return preview_begin (r, target_drawable);
    }
  if (g_str_has_prefix (cmd, "filter."))
    return change_filter (r, GIMP_DRAWABLE (layer));
  if (g_str_has_prefix (cmd, "mask."))
    return change_mask (r, layer);
  return change_layer (r, layer);
}

typedef enum
{
  RUN_SESSION,   /* No document or revision required. */
  RUN_QUERY,     /* Reads are also valid during an interaction. */
  RUN_IDLE,      /* Tracks damage only when restoring a preview. */
  RUN_EDIT,      /* Requires an idle document and tracks damage. */
  RUN_ACTIVE     /* Tracks damage and may finish an interaction. */
} CommandMode;

/* Effects describe persistent edits, potential undo entries (excluding
 * no-ops) and participation in a preview or dry run, respectively.
 */
enum
{
  MUTATES    = 1 << 0,
  PUSH_UNDO  = 1 << 1,
  PREVIEW    = 1 << 2,
  UNDOABLE   = MUTATES | PUSH_UNDO
};

typedef struct
{
  const gchar *id;
  CommandMode  mode;
  gboolean   (*run) (Request *r);
  guint        effects;
  const gchar *grants[4];
} CommandSpec;

#include "gimp_next_retouch.inc"
#include "gimp_next_channel_blend.inc"
#include "gimp_next_fill_layers.inc"
#include "gimp_next_workflows.inc"
#include "gimp_next_smart_objects.inc"
#include "gimp_next_filter_mask.inc"
#include "gimp_next_design.inc"
#include "gimp_next_brush_tools.inc"
#include "gimp_next_print.inc"
#include "gimp_next_regions.inc"

static gboolean session_commands (Request *r);

/* Dispatch and discovery share this complete protocol v1 registry. */
static const CommandSpec commands[] =
{
  { "session.ping",           RUN_SESSION, session_ping,        0,        { NULL } },
  { "session.inventory",      RUN_SESSION, session_inventory,   0,        { NULL } },
  { "session.commands",       RUN_SESSION, session_commands,    0,        { NULL } },
  { "session.documents",      RUN_SESSION, session_documents,   0,        { NULL } },
  { "batch.resizeExport",     RUN_SESSION, batch_resize_export, PREVIEW,  { "read:file", "write:destination" } },
  { "document.open",          RUN_SESSION, open_document,       0,        { "read:file" } },
  { "document.importImage",   RUN_SESSION, open_document,       0,        { "read:file" } },
  { "document.create",        RUN_SESSION, create_document,     0,        { NULL } },
  { "document.openFilterMask", RUN_IDLE,   filter_mask_command, 0,        { "read:document" } },
  { "filter.mask",            RUN_EDIT,    filter_mask_command, UNDOABLE, { "read:file", "edit:document" } },
  { "filter.maskBytes",       RUN_QUERY,   filter_mask_command, 0,        { "read:document" } },
  { "layer.gradientMap",      RUN_EDIT,    filter_mask_command, UNDOABLE, { "edit:document" } },
  { "smart.convert",          RUN_EDIT,    smart_convert,       UNDOABLE, { "edit:document" } },
  { "document.openSmart",     RUN_IDLE,    smart_command,       0,        { "read:document" } },
  { "smart.apply",            RUN_EDIT,    smart_apply,         UNDOABLE, { "read:document", "edit:document" } },
  { "smart.copy",             RUN_EDIT,    smart_command,       UNDOABLE, { "edit:document" } },
  { "smart.rasterize",        RUN_EDIT,    smart_command,       UNDOABLE, { "edit:document" } },
  { "smart.resize",           RUN_EDIT,    smart_command,       UNDOABLE, { "edit:document" } },
  { "smart.attach",           RUN_EDIT,    smart_command,       UNDOABLE, { "read:file", "edit:document" } },
  { "smart.bytes",            RUN_QUERY,   smart_command,       0,        { "read:document" } },
  { "path.geometry", RUN_IDLE, path_design, 0, { "read:document" } },
  { "path.edit", RUN_EDIT, path_design, UNDOABLE, { "read:document", "edit:document" } },
  { "path.vectorMask", RUN_EDIT, path_design, UNDOABLE, { "read:document", "edit:document" } },
  { "text.style", RUN_EDIT, type_style, UNDOABLE, { "read:document", "edit:document" } },
  { "filter.applyStack", RUN_EDIT, apply_stack, UNDOABLE, { "read:document", "edit:document" } },
  { "document.exportComp", RUN_IDLE, export_comp, 0, { "read:document", "write:destination" } },
  { "paint.captureTip", RUN_IDLE, capture_tip, 0, { "read:document" } },
  { "paint.exportAbr", RUN_IDLE, write_abr, 0, { "read:document", "write:destination" } },
  { "text.onPath", RUN_EDIT, path_type, UNDOABLE, { "read:document", "edit:document" } },
  { "layer.artboard", RUN_EDIT, create_board, UNDOABLE, { "read:document", "edit:document" } },
  { "image.plates", RUN_EDIT, print_plates, UNDOABLE, { "read:document", "edit:document" } },
  { "layer.reviseMix", RUN_EDIT, revise_mix, UNDOABLE, { "read:document", "edit:document" } },
  { "smart.link", RUN_EDIT, smart_apply, UNDOABLE, { "read:file", "edit:document" } },
  { "document.exportRegion", RUN_IDLE, export_region, 0, { "read:document", "write:destination" } },
  { "document.slices", RUN_EDIT, save_slices, UNDOABLE, { "read:document", "edit:document" } },
  { "document.layerComp",     RUN_EDIT,    layer_comp_command, UNDOABLE, { "read:document", "edit:document" } },
  { "document.historySnapshot", RUN_IDLE,  history_source_manage, 0,       { "read:document" } },
  { "document.duplicate",     RUN_IDLE,    duplicate_document,  0,        { "read:document" } },
  { "layer.copyFromDocument", RUN_EDIT,    copy_layers_between_documents, UNDOABLE, { "read:document", "edit:document" } },
  { "image.setColorTable",    RUN_EDIT,    change_color_table,  UNDOABLE, { "edit:document" } },
  { "image.trim",             RUN_EDIT,    trim_image,          UNDOABLE, { "edit:document" } },
  { "select.save",            RUN_EDIT,    selection_channel_command, UNDOABLE, { "read:selection", "edit:document" } },
  { "select.load",            RUN_EDIT,    selection_channel_command, UNDOABLE, { "read:selection", "edit:document" } },
  { "channel.fromPng",        RUN_EDIT,    selection_channel_command, UNDOABLE, { "read:file", "edit:document" } },
  { "channel.manage",         RUN_EDIT,    selection_channel_command, UNDOABLE, { "edit:document" } },
  { "select.reselect",        RUN_EDIT,    change_selection,    UNDOABLE, { "read:selection", "edit:document" } },
  { "document.state",         RUN_QUERY,   state_query,         0,        { "read:document" } },
  { "document.snapshot",      RUN_QUERY,   snapshot_query,      0,        { "read:document" } },
  { "document.save",          RUN_IDLE,    save_document,       MUTATES,  { "write:destination" } },
  { "document.saveCopy",      RUN_IDLE,    save_copy,           0,        { "read:document", "write:destination" } },
  { "document.exportImage",   RUN_IDLE,    export_image,        0,        { "read:document", "write:destination" } },
  { "document.finalizeImport",RUN_IDLE,    finalize_import_document, 0,   { "edit:document", "read:file" } },
  { "document.close",         RUN_ACTIVE,  close_document,      0,        { "edit:document" } },
  { "export.recipeRun",       RUN_IDLE,    export_recipe,       0,        { "read:document", "write:destination" } },
  { "export.estimateSize",    RUN_IDLE,    export_estimate_size,0,        { "read:document" } },
  { "assist.capturePatch",    RUN_IDLE,    capture_patch,       0,        { "read:document", "read:selection", "write:destination" } },
  { "assist.insertCandidate", RUN_EDIT,    insert_candidate,    UNDOABLE, { "read:file", "edit:document" } },
  { "projection.readRect",    RUN_QUERY,   read_rect,           0,        { "read:document" } },
  { "color.sample",           RUN_QUERY,   sample_color,        0,        { "read:document" } },
  { "image.histogram",        RUN_QUERY,   histogram,           0,        { "read:document" } },
  { "image.setResolution",    RUN_IDLE,    set_resolution,      UNDOABLE, { "edit:document" } },
  { "image.previewIndexed",   RUN_QUERY,   indexed_cmd,         0,        { "read:document" } },
  { "image.convertMode",      RUN_EDIT,    convert_mode_cmd,    UNDOABLE, { "edit:document" } },
  { "image.convertPrecision", RUN_EDIT,    convert_precision_cmd, UNDOABLE, { "edit:document" } },
  { "image.colorProfile",     RUN_EDIT,    color_profile_cmd,   UNDOABLE, { "edit:document", "read:file" } },
  { "image.resizeCanvas",     RUN_EDIT,    resize_canvas,       UNDOABLE, { "edit:document" } },
  { "image.scale",            RUN_EDIT,    scale_image,         UNDOABLE, { "edit:document" } },
  { "image.flip",             RUN_EDIT,    flip_image,          UNDOABLE, { "edit:document" } },
  { "image.rotate90",         RUN_EDIT,    rotate90_image,      UNDOABLE, { "edit:document" } },
  { "image.flatten",          RUN_EDIT,    flatten_image_cmd,   UNDOABLE, { "edit:document" } },
  { "image.crop",             RUN_EDIT,    crop_image,          UNDOABLE, { "edit:document" } },
  { "edit.copyToPng",         RUN_EDIT,    copy_to_png_cmd,     UNDOABLE, { "read:document", "write:destination", "edit:document" } },
  { "layer.pastePng",         RUN_EDIT,    paste_png_layer_cmd, UNDOABLE, { "read:file", "edit:document" } },
  { "layer.exportPng",        RUN_IDLE,    layer_command,       0,        { "read:document", "write:destination" } },
  { "layer.setClipping",      RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.addAdjustment",    RUN_EDIT,    add_adjustment_cmd,  UNDOABLE, { "edit:document" } },
  { "layer.applyLut",         RUN_EDIT,    layer_command,       UNDOABLE, { "read:file", "edit:document" } },
  { "layer.applyStyle",       RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.replacePixels",    RUN_EDIT,    layer_command,       UNDOABLE, { "read:file", "edit:document" } },
  { "layer.setAiRecipe",      RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "image.frequencySeparation", RUN_EDIT, frequency_separation_cmd, UNDOABLE, { "edit:document" } },
  { "select.byRange",         RUN_EDIT,    select_by_range_cmd, UNDOABLE, { "read:document", "edit:document" } },
  { "mask.fromPng",           RUN_EDIT,    layer_command,       UNDOABLE, { "read:file", "edit:document" } },
  { "layer.thumbnail",        RUN_QUERY,   read_thumbnail,      0,        { "read:document" } },
  { "layer.create",           RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.duplicate",        RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.viaCopy",          RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.delete",           RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.mergeDown",        RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.mergeSelected",    RUN_EDIT,    merge_selected_cmd,  UNDOABLE, { "edit:document" } },
  { "layer.mergeVisible",     RUN_EDIT,    merge_visible_cmd,   UNDOABLE, { "edit:document" } },
  { "layer.stampVisible",     RUN_EDIT,    stamp_visible_cmd,   UNDOABLE, { "edit:document" } },
  { "layer.ungroup",          RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.rasterize",        RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.flip",             RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.rotate90",         RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.fill",             RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.properties", RUN_EDIT, layer_properties, UNDOABLE, { "edit:document" } },
  { "mask.transfer", RUN_EDIT, transfer_mask, UNDOABLE, { "edit:document" } },
  { "mask.properties", RUN_EDIT, mask_properties, UNDOABLE, { "edit:document" } },
  { "image.guides", RUN_EDIT, update_guides, UNDOABLE, { "edit:document" } },
  { "image.straighten", RUN_EDIT, straighten_image, UNDOABLE, { "edit:document" } },
  { "text.replace", RUN_EDIT, replace_text_set, UNDOABLE, { "edit:document" } },
  { "layer.rename",           RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.reorder",          RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.setVisibility",    RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.setLockContent",   RUN_EDIT,    layer_command,       MUTATES,  { "edit:document" } },
  { "layer.setMode",          RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.translate",        RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.alignCenter",      RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.align",            RUN_EDIT,    align_layers,        UNDOABLE, { "edit:document" } },
  { "layer.resizeToImage",    RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.rotate",           RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.pickAt",           RUN_QUERY,   pick_layer_at,       0,        { "read:document" } },
  { "layer.groupSelected",    RUN_EDIT,    group_selected_layers, UNDOABLE, { "edit:document" } },
  { "layer.addAlpha",         RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.setTransform",     RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "layer.placeLinked",      RUN_EDIT,    layer_command,       UNDOABLE, { "read:file", "edit:document" } },
  { "layer.repairLink",       RUN_EDIT,    layer_command,       UNDOABLE, { "read:file", "edit:document" } },
  { "shape.create",           RUN_EDIT,    create_shape,        UNDOABLE, { "edit:document" } },
  { "shape.update",           RUN_EDIT,    update_shape,        UNDOABLE, { "edit:document" } },
  { "mask.add",               RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "mask.delete",            RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "mask.setShow",           RUN_EDIT,    layer_command,       PREVIEW,  { "edit:document" } },
  { "mask.setDisabled",       RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "mask.invert",            RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "text.listFonts",         RUN_SESSION, list_fonts,          0,        { NULL } },
  { "text.create",            RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "text.update",            RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "select.all",             RUN_EDIT,    change_selection,    UNDOABLE, { "edit:document" } },
  { "select.clear",           RUN_EDIT,    change_selection,    UNDOABLE, { "edit:document" } },
  { "select.invert",          RUN_EDIT,    change_selection,    UNDOABLE, { "edit:document" } },
  { "select.rect",            RUN_EDIT,    change_selection,    UNDOABLE, { "edit:document" } },
  { "select.ellipse",         RUN_EDIT,    change_selection,    UNDOABLE, { "edit:document" } },
  { "select.fromLayerAlpha",  RUN_EDIT,    change_selection,    UNDOABLE, { "edit:document" } },
  { "select.clearPixels",     RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "select.contiguous",      RUN_EDIT,    change_selection,    UNDOABLE, { "edit:document" } },
  { "layer.applyRetarget",    RUN_EDIT,    retarget_command, UNDOABLE, { "read:file", "edit:document" } },
  { "layer.fillSource",       RUN_EDIT,    fill_source_command, UNDOABLE, { "read:selection", "edit:document" } },
  { "layer.fillTile",         RUN_IDLE,    fill_tile_command, 0, { "read:document" } },
  { "image.applyImage",       RUN_EDIT,    channel_blend_command, UNDOABLE, { "read:document", "read:selection", "edit:document" } },
  { "image.calculations",     RUN_EDIT,    channel_blend_command, UNDOABLE, { "read:document", "read:selection", "edit:document" } },
  { "layer.retouch",          RUN_EDIT,    retouch_command, UNDOABLE, { "read:document", "read:selection", "edit:document" } },
  { "select.edge",            RUN_EDIT,    edge_selection_command, UNDOABLE, { "read:document", "read:selection", "edit:document" } },
  { "select.lasso",           RUN_EDIT,    change_selection,    UNDOABLE, { "edit:document" } },
  { "select.refine",          RUN_EDIT,    change_selection,    UNDOABLE, { "read:selection", "edit:document" } },
  { "select.moveContent",     RUN_EDIT,    move_selection_content, UNDOABLE, { "read:selection", "edit:document" } },
  { "select.stroke",          RUN_EDIT,    stroke_selection,    UNDOABLE, { "read:selection", "edit:document" } },
  { "select.maskBackground",  RUN_EDIT,    layer_command,       UNDOABLE, { "read:selection", "edit:document" } },
  { "paint.bucketFill",       RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "paint.gradient",         RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "path.create",            RUN_EDIT,    create_path,         UNDOABLE, { "edit:document" } },
  { "path.delete",            RUN_EDIT,    change_path,         UNDOABLE, { "edit:document" } },
  { "path.toSelection",       RUN_EDIT,    change_path,         UNDOABLE, { "edit:document" } },
  { "path.stroke",            RUN_EDIT,    change_path,         UNDOABLE, { "edit:document" } },
  { "history.undo",           RUN_ACTIVE,  history,             MUTATES,  { "edit:document" } },
  { "history.redo",           RUN_ACTIVE,  history,             MUTATES,  { "edit:document" } },
  { "history.list",           RUN_QUERY,   history_list,        0,        { "read:document" } },
  { "history.jump",           RUN_ACTIVE,  history_jump,        MUTATES,  { "edit:document" } },
  { "opacity.begin",          RUN_EDIT,    layer_command,       PREVIEW,  { "edit:document" } },
  { "opacity.update",         RUN_ACTIVE,  opacity_command,     PREVIEW,  { "edit:document" } },
  { "opacity.cancel",         RUN_ACTIVE,  opacity_command,     PREVIEW,  { "edit:document" } },
  { "opacity.commit",         RUN_ACTIVE,  opacity_command,     UNDOABLE | PREVIEW, { "edit:document" } },
  { "paint.begin",            RUN_EDIT,    layer_command,       PREVIEW,  { "edit:document" } },
  { "paint.append",           RUN_ACTIVE,  paint_command,       PREVIEW,  { "edit:document" } },
  { "paint.cancel",           RUN_ACTIVE,  paint_command,       PREVIEW,  { "edit:document" } },
  { "paint.commit",           RUN_ACTIVE,  paint_command,       UNDOABLE | PREVIEW, { "edit:document" } },
  { "filter.previewBegin",    RUN_EDIT,    layer_command,       PREVIEW,  { "edit:document" } },
  { "filter.previewUpdate",   RUN_ACTIVE,  preview_command,     PREVIEW,  { "edit:document" } },
  { "filter.previewAbort",    RUN_ACTIVE,  preview_command,     PREVIEW,  { "edit:document" } },
  { "filter.commitLive",      RUN_ACTIVE,  preview_command,     UNDOABLE | PREVIEW, { "edit:document" } },
  { "filter.revise",          RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } },
  { "filter.setVisible",      RUN_EDIT,    layer_command,       MUTATES,  { "edit:document" } },
  { "filter.remove",          RUN_EDIT,    layer_command,       UNDOABLE, { "edit:document" } }
};

static gboolean
session_commands (Request *r)
{
  JsonArray *list = json_array_new ();
  guint      i, j;

  for (i = 0; i < G_N_ELEMENTS (commands); i++)
    {
      const CommandSpec *spec = &commands[i];
      JsonObject        *entry = json_object_new ();
      JsonArray         *grants = json_array_new ();
      g_autofree gchar  *category = g_strndup (spec->id, strchr (spec->id, '.') - spec->id);

      json_object_set_string_member (entry, "id", spec->id);
      json_object_set_string_member (entry, "category", category);
      json_object_set_int_member (entry, "version", 1);
      json_object_set_boolean_member (entry, "mutatesDocument", (spec->effects & MUTATES) != 0);
      json_object_set_boolean_member (entry, "createsUndo", (spec->effects & PUSH_UNDO) != 0);
      json_object_set_boolean_member (entry, "previewSupported", (spec->effects & PREVIEW) != 0);
      for (j = 0; j < G_N_ELEMENTS (spec->grants) && spec->grants[j]; j++)
        json_array_add_string_element (grants, spec->grants[j]);
      json_object_set_array_member (entry, "requiredGrants", grants);
      json_array_add_object_element (list, entry);
    }
  json_object_set_int_member (r->data, "protocol", 1);
  json_object_set_int_member (r->data, "count", G_N_ELEMENTS (commands));
  json_object_set_array_member (r->data, "commands", list);
  return TRUE;
}

static gboolean
run_with_damage (Request           *r,
                 const CommandSpec *spec,
                 gboolean           restore_preview)
{
  guint64  before_revision = r->doc->revision;
  gboolean ok;
  GArray  *damage = gimp_next_damage_start (r->doc->image);
  GimpNextMaskViews *shown = NULL;
  /* Restore before even the first composite read of an edit or gesture. Include
   * the restoration in the damage regions returned to the renderer. */
  if (restore_preview)
    {
      clear_mode_preview_baselines (r->doc, TRUE);
      flush_projection (r->doc->image);
    }
  /* These operations commit a composite. Never bake an inspection view
   * into the new pixels, even when a nested group mask is being viewed. */
  if (spec->run == merge_visible_cmd || spec->run == merge_selected_cmd ||
      spec->run == flatten_image_cmd || spec->run == stamp_visible_cmd ||
      spec->run == copy_to_png_cmd || spec->run == smart_convert ||
      spec->run == add_adjustment_cmd || str_eq (r->command, "layer.applyLut") ||
      str_eq (r->command, "layer.mergeDown") || str_eq (r->command, "layer.rasterize"))
    shown = gimp_next_hide_inspected_masks (r->doc->image);

  if (str_eq (r->command, "layer.delete") || str_eq (r->command, "layer.mergeDown") ||
      str_eq (r->command, "layer.rasterize") || spec->run == merge_visible_cmd || spec->run == merge_selected_cmd ||
      spec->run == flatten_image_cmd || spec->run == crop_image)
    {
      GimpImage *image = r->doc->image;
      GPtrArray *watched = nc_cache_watch_removals (image);
      ok = spec->run (r);
      nc_cache_unwatch (image, watched);
    }
  else
    ok = spec->run (r);
  gimp_next_restore_inspected_masks (shown);
  /* A failed history jump can still have moved through part of the stack. */
  if (spec->mode != RUN_IDLE && spec->run != close_document && r->doc && r->doc->image &&
      (ok || r->doc->revision != before_revision))
    sync_clipping_masks (r->doc->image);
  finish_damage (r, damage);
  if (restore_preview)
    {
      /* Rejections omit data, so move the damage to error.details. */
      JsonObject *details = r->data;

      if (! ok)
        {
          JsonArray *rects = json_object_get_array_member (r->data, "dirtyRegions");

          r->doc->revision++;
          details = json_object_new ();
          json_object_set_array_member (details, "dirtyRegions", json_array_ref (rects));
          json_object_set_object_member (r->error, "details", details);
        }
      else if (str_eq (r->command, "layer.setMode") && r->doc->revision == before_revision)
        {
          /* A click on the original mode can still end a visible hover. */
          r->doc->revision++;
        }
      json_object_set_boolean_member (details, "restoredPreview", TRUE);
      json_object_set_string_member (details, "document", r->doc->id);
      json_object_set_int_member (details, "incarnation", r->doc->incarnation);
      json_object_set_int_member (details, "revision", r->doc->revision);
    }
  return ok;
}

static gboolean
is_mode_preview_or_restore (Request *r)
{
  gboolean flag;

  return str_eq (r->command, "layer.setMode") &&
         ((get_bool (r->args, "preview", &flag) && flag) ||
          (get_bool (r->args, "restorePreview", &flag) && flag));
}

static gboolean
dispatch (Request    *r,
          JsonObject *envelope)
{
  Worker            *worker = r->worker;
  const gchar       *id = get_string (envelope, "document");
  const gchar       *session = get_string (envelope, "session");
  JsonNode          *args = json_object_get_member (envelope, "arguments");
  gint64             protocol, incarnation, revision = -1;
  guint64            before_undo = 0;
  const CommandSpec *spec = NULL;
  guint              i;
  gboolean           has_preview;

  if (! get_int (envelope, "protocol", &protocol) || protocol != 1)
    return fail (r, "UNSUPPORTED_PROTOCOL", "Expected protocol version 1", "protocol");
  if (! get_string (envelope, "requestId"))
    return invalid (r, "requestId");
  if (! r->command)
    return invalid (r, "command");
  if (json_object_has_member (envelope, "session") && ! session)
    return invalid (r, "session");
  if (! args || ! JSON_NODE_HOLDS_OBJECT (args))
    return invalid (r, "arguments");
  r->args = json_node_get_object (args);

  /* A client-selected identity must also fit the bounded state response.
   * Reject an oversized ID during negotiation, never truncate a live ID. */
  if (! worker->session_id && session && *session && ! *bounded_label (session, 128))
    return invalid (r, "session");
  if (! worker->session_id)
    worker->session_id = session && *session ? g_strdup (session) : g_uuid_string_random ();
  if (session && *session && ! str_eq (session, worker->session_id))
    return fail (r, "STALE_SESSION", "Session does not match this worker", "session");
  if (json_object_has_member (envelope, "expectedSession") &&
      ! str_eq (get_string (envelope, "expectedSession"), worker->session_id))
    return fail (r, "STALE_SESSION", "Session does not match this worker", "expectedSession");

  for (i = 0; i < G_N_ELEMENTS (commands); i++)
    if (str_eq (r->command, commands[i].id))
      {
        spec = &commands[i];
        break;
      }
  if (spec && spec->mode != RUN_QUERY)
    g_queue_clear_full (&worker->fit_tiles, g_free);
  if (spec && spec->mode == RUN_SESSION)
    return spec->run (r);

  r->doc = id ? g_hash_table_lookup (worker->documents, id) : NULL;
  if (! r->doc || ! get_int (envelope, "incarnation", &incarnation) ||
      incarnation < 1 || (guint64) incarnation != r->doc->incarnation)
    return fail (r, "STALE_INCARNATION", "Document is closed or has changed", "incarnation");
  if (json_object_has_member (envelope, "baseRevision") &&
      (! get_int (envelope, "baseRevision", &revision) || revision < -1))
    return invalid (r, "baseRevision");
  if (revision >= 0 && (guint64) revision != r->doc->revision)
    return fail (r, "STALE_REVISION", "Document revision has changed", "baseRevision");

  if (spec && spec->mode == RUN_QUERY)
    return spec->run (r);
  if (r->doc->interaction && (! spec || spec->mode != RUN_ACTIVE))
    return fail (r, "BUSY_INTERACTION", "Finish the active interaction first", id);
  if (! spec)
    return fail (r, "UNKNOWN_COMMAND", "Unknown protocol v1 command", "command");
  has_preview = r->doc->mode_preview_baselines && g_hash_table_size (r->doc->mode_preview_baselines);
  if (spec->mode == RUN_IDLE)
    {
      if (has_preview)
        {
          if (spec->run == duplicate_document || spec->run == history_source_manage || spec->run == smart_command || spec->run == save_document || spec->run == save_copy ||
              spec->run == export_image || spec->run == export_recipe ||
              spec->run == capture_patch || spec->run == layer_command)
            return fail (r, "BUSY_INTERACTION", "Finish the blend mode preview first", id);
          if ((spec->effects & MUTATES) || spec->run == finalize_import_document)
            return run_with_damage (r, spec, TRUE);
        }
      return spec->run (r);
    }

  if (spec->effects & PUSH_UNDO)
    before_undo = undo_entry_id (gimp_undo_stack_peek (gimp_image_get_undo_stack (r->doc->image)));
  if (! run_with_damage (r, spec, has_preview &&
                         (spec->effects & (MUTATES | PREVIEW)) &&
                         ! is_mode_preview_or_restore (r)))
    return FALSE;
  if (spec->run == close_document)
    {
      g_hash_table_remove (worker->documents, id);
      r->doc = NULL;
    }
  else if (! r->doc->interaction)
    {
      if (spec->effects & PUSH_UNDO)
        {
          guint64 top = undo_entry_id (gimp_undo_stack_peek (gimp_image_get_undo_stack (r->doc->image)));

          if (top && top != before_undo)
            json_object_set_int_member (r->data, "createdUndoId", top);
        }
      snapshot (r);
    }
  return TRUE;
}

/* The only clean EOF is between complete frames. */
static gboolean
read_exact (gpointer  buffer,
            gsize     length,
            gboolean *clean_eof)
{
  guchar *p = buffer;
  gsize   offset = 0;

  while (offset < length)
    {
      gssize n = read (0, p + offset, length - offset);

      if (n < 0 && errno == EINTR)
        continue;
      if (n <= 0)
        {
          if (clean_eof && n == 0 && offset == 0)
            *clean_eof = TRUE;
          return FALSE;
        }
      offset += n;
    }
  return TRUE;
}

static gboolean
write_exact (gint          fd,
             gconstpointer buffer,
             gsize         length)
{
  const guchar *p = buffer;
  gsize         offset = 0;

  while (offset < length)
    {
      gssize n = write (fd, p + offset, length - offset);

      if (n < 0 && errno == EINTR)
        continue;
      if (n <= 0)
        return FALSE;
      offset += n;
    }
  return TRUE;
}

/* Count containers, stopping before either encoder or decoder can exhaust
 * its recursion budget. Include the envelope in the depth calculation. */
static guint
json_node_max_depth (JsonNode *node,
                     guint     depth)
{
  guint maximum;

  if (! JSON_NODE_HOLDS_OBJECT (node) && ! JSON_NODE_HOLDS_ARRAY (node))
    return depth;
  maximum = ++depth;
  if (depth > MAX_JSON_DEPTH)
    return depth;
  if (JSON_NODE_HOLDS_OBJECT (node))
    {
      JsonObjectIter iter;
      JsonNode      *child;

      json_object_iter_init (&iter, json_node_get_object (node));
      while (maximum <= MAX_JSON_DEPTH && json_object_iter_next (&iter, NULL, &child))
        {
          guint child_depth = json_node_max_depth (child, depth);

          maximum = MAX (maximum, child_depth);
        }
    }
  else
    {
      JsonArray *array = json_node_get_array (node);

      for (guint i = 0; maximum <= MAX_JSON_DEPTH && i < json_array_get_length (array); i++)
        {
          guint child_depth = json_node_max_depth (json_array_get_element (array, i), depth);

          maximum = MAX (maximum, child_depth);
        }
    }
  return maximum;
}

static gchar *
encode_response (Request     *r,
                 const gchar *request_id,
                 gdouble      elapsed,
                 gsize       *length,
                 guint       *depth)
{
  JsonBuilder   *builder = json_builder_new ();
  JsonGenerator *generator = json_generator_new ();
  JsonNode      *body = json_node_new (JSON_NODE_OBJECT);
  JsonNode      *root;
  gchar         *json;

  json_builder_begin_object (builder);
  json_builder_set_member_name (builder, "protocol");
  json_builder_add_int_value (builder, 1);
  json_builder_set_member_name (builder, "requestId");
  json_builder_add_string_value (builder, request_id ? request_id : "");
  json_builder_set_member_name (builder, "session");
  json_builder_add_string_value (builder, r->worker->session_id ? r->worker->session_id : "");
  json_builder_set_member_name (builder, "ok");
  json_builder_add_boolean_value (builder, ! r->error);
  json_builder_set_member_name (builder, "workerMs");
  json_builder_add_double_value (builder, elapsed);
  json_builder_set_member_name (builder, r->error ? "error" : "data");
  json_node_set_object (body, r->error ? r->error : r->data);
  json_builder_add_value (builder, body);
  json_builder_end_object (builder);
  root = json_builder_get_root (builder);
  *depth = json_node_max_depth (root, 0);
  *length = 0;
  json = NULL;
  if (*depth <= MAX_JSON_DEPTH)
    {
      json_generator_set_root (generator, root);
      json = json_generator_to_data (generator, length);
    }
  json_node_free (root);
  g_object_unref (generator);
  g_object_unref (builder);
  return json;
}

static gboolean
valid_frame_text (const gchar *json,
                  gsize        length)
{
  const gchar *escape;

  if (! length || ! g_utf8_validate (json, length, NULL))
    return FALSE;

  /* JSON-GLib exposes NUL-terminated strings. Reject an escaped NUL before
   * it can turn a longer command, ID or filename into a valid prefix.
   * Skip escaped backslashes so a literal "\\u0000" remains usable.
   */
  while ((escape = strchr (json, '\\')))
    {
      if (! escape[1] || g_str_has_prefix (escape + 1, "u0000"))
        return FALSE;
      json = escape + 2;
    }
  return TRUE;
}

static gboolean
handle_frame (Worker      *worker,
              gint         output,
              const gchar *json,
              guint32      json_len,
              guint32      bin_len)
{
  gint64       start = g_get_monotonic_time ();
  JsonParser  *parser = json_parser_new ();
  JsonNode    *root = NULL;
  Request      r = { 0 };
  const gchar *request_id = NULL;
  gchar       *response;
  gsize        length = 0;
  guint        depth;
  gdouble      elapsed;
  guint32      header[2];
  gboolean     written;
  gboolean     opening;

  r.worker = worker;
  r.data = json_object_new ();
#if JSON_CHECK_VERSION(1, 10, 0)
  json_parser_set_strict (parser, TRUE);
#endif
  if (valid_frame_text (json, json_len) &&
      json_parser_load_from_data (parser, json, json_len, NULL))
    root = json_parser_get_root (parser);
  if (root && JSON_NODE_HOLDS_OBJECT (root))
    {
      JsonObject *envelope = json_node_get_object (root);

      request_id = get_string (envelope, "requestId");
      r.command = get_string (envelope, "command");
      if (bin_len)
        fail (&r, "INVALID_ARGUMENT", "This command takes no binary input", "bin_len");
      else if ((str_eq (r.command, "document.open") || str_eq (r.command, "document.importImage")) &&
               request_id && *request_id && ! *bounded_label (request_id, 256))
        invalid (&r, "requestId");
      else
        dispatch (&r, envelope);
    }
  else
    fail (&r, "INVALID_JSON", "Expected a UTF-8 JSON object", "json");

  elapsed = (g_get_monotonic_time () - start) / 1000.0;
  opening = r.registered && (str_eq (r.command, "document.open") ||
                             str_eq (r.command, "document.importImage"));
  response = encode_response (&r, request_id, elapsed, &length, &depth);
  if (opening && ! r.error && (! response || length > MAX_JSON || depth > MAX_JSON_DEPTH))
    {
      g_free (response);
      compact_open (&r, TRUE);
      response = encode_response (&r, request_id, elapsed, &length, &depth);
    }
  if ((length > MAX_JSON || depth > MAX_JSON_DEPTH) && ! r.error && r.doc &&
      (str_eq (r.command, "document.save") || str_eq (r.command, "document.saveCopy")))
    {
      g_free (response);
      save_ack (&r, TRUE);
      response = encode_response (&r, request_id, elapsed, &length, &depth);
    }
  if (length > MAX_JSON || depth > MAX_JSON_DEPTH)
    {
      gboolean restored = FALSE;

      /* Preserve the completed restoration even if its snapshot or damage
       * cannot be sent. Only copy bounded, worker-owned fields. */
      get_bool (r.data, "restoredPreview", &restored);
      if (! restored && r.error && json_object_has_member (r.error, "details"))
        get_bool (json_object_get_object_member (r.error, "details"), "restoredPreview", &restored);
      g_free (response);
      g_clear_pointer (&r.error, json_object_unref);
      fail (&r, "FRAME_TOO_LARGE", "Response JSON exceeds size or nesting limit", "json");
      if (restored && r.doc)
        {
          JsonObject *details = json_object_new ();

          json_object_set_boolean_member (details, "restoredPreview", TRUE);
          json_object_set_string_member (details, "document", r.doc->id);
          json_object_set_int_member (details, "incarnation", r.doc->incarnation);
          json_object_set_int_member (details, "revision", r.doc->revision);
          json_object_set_object_member (r.error, "details", details);
        }
      response = encode_response (&r, request_id, elapsed, &length, &depth);
    }

  header[0] = GUINT32_TO_LE ((guint32) length);
  header[1] = GUINT32_TO_LE (r.error ? 0 : r.length);
  written = response && length <= MAX_JSON &&
            write_exact (output, header, sizeof (header)) &&
            write_exact (output, response, length) &&
            (r.error || write_exact (output, r.pixels, r.length));
  if (r.registered && (r.error || ! written))
    g_hash_table_remove (worker->documents, r.doc->id);
  fflush (stdout);
  g_free (response);
  g_free (r.pixels);
  g_clear_pointer (&r.error, json_object_unref);
  json_object_unref (r.data);
  g_object_unref (parser);
  return written;
}

static gboolean
serve (Worker *worker,
       gint    output)
{
  for (;;)
    {
      guint32           header[2];
      guint32           json_len, bin_len, remaining;
      gboolean          eof = FALSE;
      g_autofree gchar *json = NULL;

      if (! read_exact (header, sizeof (header), &eof))
        return eof;

      json_len = GUINT32_FROM_LE (header[0]);
      bin_len = GUINT32_FROM_LE (header[1]);
      if (json_len > MAX_JSON || bin_len > MAX_BINARY)
        {
          g_printerr ("Input frame exceeds protocol v1 limits\n");
          return FALSE;
        }
      json = g_malloc (json_len + 1);
      if (! read_exact (json, json_len, NULL))
        return FALSE;
      json[json_len] = '\0';

      /* No v1 command consumes binary input. Drain it before reporting
       * the error so the next header still starts at a frame boundary.
       */
      remaining = bin_len;
      while (remaining)
        {
          guchar chunk[8192];
          gsize  count = MIN (remaining, sizeof (chunk));

          if (! read_exact (chunk, count, NULL))
            return FALSE;
          remaining -= count;
        }
      if (! handle_frame (worker, output, json, json_len, bin_len))
        return FALSE;

      /* GIMP queues a weak reference for each projection flush, even
       * when finish_damage() has already rendered it synchronously.
       * The pipe loop replaces the GUI main loop. Dispatch one ready
       * batch between requests so those references get released, without
       * waiting for new events or draining recurring idle sources. */
      g_main_context_iteration (NULL, FALSE);
    }
}

int
main (int    argc,
      char **argv)
{
  Worker            worker = { 0 };
  g_autoptr (GError) error = NULL;
  g_autofree gchar *dir = NULL;
  g_autofree gchar *cache = NULL;
  gint              result = 1;
  gint              output;

  /* Reserve the original stdout exclusively for frames. Also redirect
   * printf/g_print from libraries, including during startup and teardown.
   */
#ifdef G_OS_WIN32
  _setmode (0, _O_BINARY);
  _setmode (1, _O_BINARY);
#else
  signal (SIGPIPE, SIG_IGN);
#endif
  output = dup (1);
  if (output < 0 || dup2 (2, 1) < 0)
    {
      g_printerr ("Cannot reserve protocol output: %s\n", g_strerror (errno));
      return 1;
    }

  if (argc == 1)
    dir = g_dir_make_tmp ("gimp-next-worker-XXXXXX", &error);
  else if (argc == 3 && str_eq (argv[1], "--gimpdir") && *argv[2])
    dir = g_canonicalize_filename (argv[2], NULL);
  else
    g_printerr ("Usage: gimp-next-worker [--gimpdir DIR]\n");
  if (! dir)
    goto out;

  g_setenv ("GIMP3_DATADIR", M1_SOURCE_ROOT "/data", FALSE);
  g_setenv ("GIMP3_SYSCONFDIR", M1_SOURCE_ROOT "/etc", FALSE);
  /* Select GimpColorTransform's LCMS backend before GEGL starts threads.
   * Its unoptimized float path preserves excursions beyond the sRGB gamut.
   */
  g_setenv ("GIMP_COLOR_TRANSFORM_DISABLE_BABL", "1", FALSE);
  /* babl 0.1.128 can keep an indexed-to-float lookup table after the
   * image palette changes. Undo or reducing the palette then displays
   * colors from the previous table until the document is reopened.
   * Select the uncached conversion path before GEGL starts threads. */
  g_setenv ("BABL_LUT", "0", TRUE);
  /* With many ICC spaces loaded, babl's search for an optimized series
   * of conversions can take tens of seconds on the first small tile.
   * Prefer direct paths and let babl use its reference fallback. */
  g_setenv ("BABL_PATH_LENGTH", "1", FALSE);
  cache = g_build_filename (dir, ".cache", NULL);
  g_setenv ("XDG_CACHE_HOME", cache, TRUE);

  worker.session = gimp_next_session_new (dir, &error);
  if (worker.session)
    {
      const gchar               *limit = g_getenv ("GIMP_NEXT_TEST_MAX_UNDO_LEVELS");
      nc_text_install_hooks ();

      if (limit && *limit)
        {
          Gimp *gimp = gimp_next_session_get_gimp (worker.session);

          /* GIMP retains at least this many entries even with no memory
           * budget. Test workers can thus force deterministic eviction.
           */
          gimp->config->levels_of_undo = CLAMP (g_ascii_strtoll (limit, NULL, 10), 2, 1024);
          gimp->config->undo_size = 0;
        }

      worker.documents = g_hash_table_new_full (g_str_hash, g_str_equal, NULL, free_document);
      result = serve (&worker, output) ? 0 : 1;
      g_queue_clear_full (&worker.fit_tiles, g_free);
      g_hash_table_unref (worker.documents);
      g_free (worker.session_id);
      nc_text_restore_hooks ();
      gimp_next_session_free (worker.session);
    }

out:
  close (output);
  if (error)
    g_printerr ("%s\n", error->message);
  if (dir && argc == 1)
    {
      g_autoptr (GFile) profile = g_file_new_for_path (dir);

      if (! gimp_file_delete_recursive (profile, NULL))
        g_printerr ("Cannot remove temporary profile %s\n", dir);
    }
  return result;
}
