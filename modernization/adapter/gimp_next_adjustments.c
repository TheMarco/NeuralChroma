/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include "gimp_next_request.h"

gboolean
add_adjustment_cmd (Request *r)
{
  GimpImage   *image = r->doc->image;
  const gchar *kind = get_string (r->args, "kind");
  const gchar *custom_name = optional_string (r->args, "name", NULL);
  gboolean     clip_to_below = FALSE;
  GimpLayer   *anchor = NULL;
  const gchar *op_name = NULL;
  const gchar *default_label = NULL;
  const gchar *prop_names[6] = { NULL };
  gdouble      prop_vals[6] = { 0 };
  guint        n_props = 0;
  gint         w = gimp_image_get_width (image);
  gint         h = gimp_image_get_height (image);
  gint         ox = 0, oy = 0;
  GimpLayer   *adj_layer;
  GimpLayerMask *mask;
  GimpDrawableFilter *filter;
  GError      *error = NULL;
  GeglBuffer  *backdrop;
  GimpLayer   *parent = NULL;
  gint         pos = 0;

  if (! kind)
    return invalid (r, "kind");
  if (json_object_has_member (r->args, "clipToBelow") &&
      ! get_bool (r->args, "clipToBelow", &clip_to_below))
    return invalid (r, "clipToBelow");
  if (json_object_has_member (r->args, "afterLayerId"))
    {
      anchor = lookup_layer (r, "afterLayerId");
      if (! anchor)
        return FALSE;
    }

  if (str_eq (kind,"channel-mixer") || str_eq (kind,"selective-color"))
    {
      NcColorMix mix={0};
      if (! nc_read_mix (r->args,&mix)) return invalid (r,"values");
      op_name=mix.kind==1?"nc:channel-mixer":"nc:selective-color";
      default_label=mix.kind==1?"Channel Mixer":"Selective Color";
    }
  else if (str_eq (kind, "gradient-map"))
    {
      if (! valid_hex (optional_string (r->args, "startColor", "#000000")) ||
          ! valid_hex (optional_string (r->args, "endColor", "#ffffff")))
        return invalid (r, "startColor");
      op_name = "nc:gradient-map"; default_label = "Gradient Map";
    }
  else if (str_eq (kind, "posterize"))
    {
      op_name = "gimp:posterize"; default_label = "Posterize";
      prop_names[0] = "levels"; prop_vals[0] = 8; n_props = 1;
    }
  else if (str_eq (kind, "threshold"))
    {
      op_name = "gimp:threshold"; default_label = "Threshold";
      prop_names[0] = "low"; prop_vals[0] = 0.5;
      prop_names[1] = "high"; prop_vals[1] = 1; n_props = 2;
    }
  else if (str_eq (kind, "curves"))
    { op_name = "gimp:curves"; default_label = "Curves Adjustment"; }
  else if (str_eq (kind, "levels"))
    {
      op_name = "gimp:levels"; default_label = "Levels Adjustment";
    }
  else if (str_eq (kind, "hue-saturation"))
    {
      /* F8 fix: gegl:hue-chroma accepts direct scalar hue/chroma/lightness properties */
      op_name = "gegl:hue-chroma"; default_label = "Hue / Saturation";
      prop_names[0] = "hue"; prop_vals[0] = 0.0;
      prop_names[1] = "chroma"; prop_vals[1] = 0.0;
      prop_names[2] = "lightness"; prop_vals[2] = 0.0;
      n_props = 3;
    }
  else if (str_eq (kind, "color-balance"))
    {
      /* F8 fix: gimp:color-balance uses GimpColorBalanceConfig (instantiated below) */
      op_name = "gimp:color-balance"; default_label = "Color Balance";
    }
  else if (str_eq (kind, "brightness-contrast"))
    {
      op_name = "gegl:brightness-contrast"; default_label = "Brightness / Contrast";
      prop_names[0] = "brightness"; prop_vals[0] = 0.0;
      prop_names[1] = "contrast"; prop_vals[1] = 1.0;
      n_props = 2;
    }
  else if (str_eq (kind, "exposure"))
    {
      op_name = "gegl:exposure"; default_label = "Exposure Adjustment";
      prop_names[0] = "exposure"; prop_vals[0] = 0.0;
      prop_names[1] = "black-level"; prop_vals[1] = 0.0;
      n_props = 2;
    }
  else if (str_eq (kind, "bw-mono"))
    {
      op_name = "gegl:mono-mixer"; default_label = "Black & White";
      prop_names[0] = "red"; prop_vals[0] = 0.35;
      prop_names[1] = "green"; prop_vals[1] = 0.50;
      prop_names[2] = "blue"; prop_vals[2] = 0.15;
      n_props = 3;
    }
  else if (str_eq (kind, "vibrance"))
    {
      op_name = "gegl:saturation"; default_label = "Vibrance / Saturation";
      prop_names[0] = "scale"; prop_vals[0] = 1.15;
      n_props = 1;
    }
  else if (str_eq (kind, "invert"))
    { op_name = "gegl:invert-gamma"; default_label = "Invert Adjustment"; }
  else if (str_eq (kind, "color-temperature"))
    {
      op_name = "gegl:color-temperature"; default_label = "White Balance / Temp";
      prop_names[0] = "original-temperature"; prop_vals[0] = 6500.0;
      prop_names[1] = "intended-temperature"; prop_vals[1] = 6500.0;
      n_props = 2;
    }
  else
    return invalid (r, "kind");

  if (custom_name && ! valid_name (custom_name))
    return invalid (r, "name");

  /* Snapshot backdrop pixels (either target layer when clipped, or full projection). */
  if (clip_to_below && anchor && ! gimp_viewable_get_children (GIMP_VIEWABLE (anchor)))
    {
      w = gimp_item_get_width (GIMP_ITEM (anchor));
      h = gimp_item_get_height (GIMP_ITEM (anchor));
      gimp_item_get_offset (GIMP_ITEM (anchor), &ox, &oy);
      backdrop = gimp_drawable_get_buffer (GIMP_DRAWABLE (anchor));
    }
  else
    {
      flush_projection (image);
      backdrop = gimp_pickable_get_buffer (GIMP_PICKABLE (gimp_image_get_projection (image)));
    }

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Add adjustment layer");
  adj_layer = gimp_layer_new (image, w, h,
                              gimp_image_get_layer_format (image, TRUE),
                              custom_name ? custom_name : default_label,
                              1.0, GIMP_LAYER_MODE_NORMAL);
  if (! adj_layer)
    {
      gimp_image_undo_group_end (image);
      return fail (r, "FAILED", "Could not allocate adjustment layer", "kind");
    }
  {
    GeglRectangle rect = { 0, 0, w, h };
    gegl_buffer_copy (backdrop, &rect, GEGL_ABYSS_NONE,
                      gimp_drawable_get_buffer (GIMP_DRAWABLE (adj_layer)), &rect);
  }
  gimp_item_set_offset (GIMP_ITEM (adj_layer), ox, oy);
  if (clip_to_below)
    gimp_layer_set_composite_mode (adj_layer, GIMP_LAYER_COMPOSITE_CLIP_TO_BACKDROP, FALSE);

  if (json_object_has_member (r->args, "parentId") &&
      ! JSON_NODE_HOLDS_NULL (json_object_get_member (r->args, "parentId")))
    {
      if (! layer_destination (r, NULL, &parent, &pos))
        {
          g_object_unref (adj_layer);
          gimp_image_undo_group_end (image);
          return FALSE;
        }
    }
  else if (anchor)
    {
      GimpItem *pitem = gimp_item_get_parent (GIMP_ITEM (anchor));
      if (pitem && GIMP_IS_LAYER (pitem))
        parent = GIMP_LAYER (pitem);
      pos = gimp_item_get_index (GIMP_ITEM (anchor));
      if (pos < 0)
        pos = 0;
    }
  if (! gimp_image_add_layer (image, adj_layer, parent, pos, TRUE))
    {
      g_object_unref (adj_layer);
      gimp_image_undo_group_end (image);
      return fail (r, "FAILED", "Could not add adjustment layer", "kind");
    }

  /* Attach built-in white mask so users can paint local adjustment masks immediately. */
  mask = gimp_layer_create_mask (adj_layer, GIMP_ADD_MASK_WHITE, NULL);
  if (mask)
    gimp_layer_add_mask (adj_layer, mask, FALSE, TRUE, NULL);

  if (g_str_has_prefix (op_name,"nc:")) goto adjustment_metadata;

  /* Attach live editable GEGL/GIMP filter onto the adjustment layer. */
  if (str_eq (op_name, "gimp:levels"))
    {
      GimpLevelsConfig *cfg = new_levels ();
      filter = gimp_next_filter_preview_config (r->worker->session, GIMP_DRAWABLE (adj_layer),
                                                op_name, default_label, G_OBJECT (cfg), &error);
      g_object_unref (cfg);
    }
  else if (str_eq (op_name, "gimp:curves"))
    {
      GimpCurvesConfig *cfg = g_object_new (GIMP_TYPE_CURVES_CONFIG, NULL);
      filter = gimp_next_filter_preview_config (r->worker->session,
                                                GIMP_DRAWABLE (adj_layer),
                                                "gimp:curves", default_label,
                                                G_OBJECT (cfg), &error);
      g_object_unref (cfg);
    }
  else if (str_eq (op_name, "gimp:color-balance"))
    {
      GimpColorBalanceConfig *cfg = g_object_new (GIMP_TYPE_COLOR_BALANCE_CONFIG, NULL);
      filter = gimp_next_filter_preview_config (r->worker->session,
                                                GIMP_DRAWABLE (adj_layer),
                                                "gimp:color-balance", default_label,
                                                G_OBJECT (cfg), &error);
      g_object_unref (cfg);
    }
  else
    {
      filter = gimp_next_filter_preview_begin (r->worker->session,
                                               GIMP_DRAWABLE (adj_layer),
                                               op_name, default_label,
                                               prop_names, prop_vals, n_props,
                                               &error);
    }
  if (! filter)
    {
      gimp_image_remove_layer (image, adj_layer, TRUE, NULL);
      gimp_image_undo_group_end (image);
      return error ? native_error (r, error, "kind")
                   : fail (r, "FAILED", "Could not attach live adjustment filter", "kind");
    }
  gimp_next_filter_commit_live (filter);
  set_id (r->data, "filterId", "filter", gimp_drawable_filter_get_id (filter));
  g_object_unref (filter);
  g_clear_error (&error);

adjustment_metadata:
  {
    JsonObject *meta = json_object_new ();
    if (str_eq (kind,"channel-mixer") || str_eq (kind,"selective-color"))
      {
        gboolean relative=FALSE;
        get_bool (r->args,"relative",&relative);
        json_object_set_boolean_member (meta,"relative",relative);
        json_object_set_member (meta,"values",json_node_copy (json_object_get_member (r->args,"values")));
      }
    if (str_eq (kind, "gradient-map"))
      {
        json_object_set_string_member (meta, "startColor", optional_string (r->args, "startColor", "#000000"));
        json_object_set_string_member (meta, "endColor", optional_string (r->args, "endColor", "#ffffff"));
      }
    json_object_set_string_member (meta, "kind", kind);
    json_object_set_string_member (meta, "operation", op_name);
    json_object_set_boolean_member (meta, "clipToBelow", clip_to_below);
    attach_parasite_json (GIMP_ITEM (adj_layer), ADJUSTMENT_PARASITE_NAME, meta, TRUE);
    json_object_unref (meta);
  }

  gimp_image_undo_group_end (image);
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (adj_layer)));
  r->doc->revision++;
  return TRUE;
}

gboolean
frequency_separation_cmd (Request *r)
{
  GimpImage  *image = r->doc->image;
  gdouble     radius = 4.0;
  GimpLayer  *source = NULL;
  gint        w, h, ox = 0, oy = 0;
  gfloat     *orig;
  gfloat     *low_rgba;
  gfloat     *high_rgba;
  gfloat     *ch_in;
  gfloat     *ch_out;
  gsize       npix, i;
  gint        c;
  GimpLayer  *group;
  GimpLayer  *low_layer;
  GimpLayer  *high_layer;

  if (json_object_has_member (r->args, "radius") &&
      (! get_number (r->args, "radius", &radius) || radius < 0.5 || radius > 60.0))
    return invalid (r, "radius");
  if (json_object_has_member (r->args, "layerId"))
    {
      source = lookup_layer (r, "layerId");
      if (! source)
        return FALSE;
    }

  if (source && ! gimp_viewable_get_children (GIMP_VIEWABLE (source)))
    {
      w = gimp_item_get_width (GIMP_ITEM (source));
      h = gimp_item_get_height (GIMP_ITEM (source));
      gimp_item_get_offset (GIMP_ITEM (source), &ox, &oy);
      orig = g_new (gfloat, (gsize) w * (gsize) h * 4u);
      {
        GeglRectangle rect = { 0, 0, w, h };
        gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (source)),
                         &rect, 1.0, babl_format ("R'G'B'A float"),
                         orig, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      }
    }
  else
    {
      GeglRectangle rect;
      w = gimp_image_get_width (image);
      h = gimp_image_get_height (image);
      rect.x = 0; rect.y = 0; rect.width = w; rect.height = h;
      orig = g_new (gfloat, (gsize) w * (gsize) h * 4u);
      flush_projection (image);
      gegl_buffer_get (gimp_pickable_get_buffer (GIMP_PICKABLE (gimp_image_get_projection (image))),
                       &rect, 1.0, babl_format ("R'G'B'A float"), orig,
                       GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
    }

  npix = (gsize) w * (gsize) h;
  low_rgba = g_new (gfloat, npix * 4u);
  high_rgba = g_new (gfloat, npix * 4u);
  ch_in = g_malloc (npix * sizeof (gfloat));
  ch_out = g_malloc (npix * sizeof (gfloat));

  /* Blur RGB channels for Low Frequency; keep alpha intact. */
  for (c = 0; c < 3; c++)
    {
      for (i = 0; i < npix; i++)
        ch_in[i] = (gfloat) orig[i * 4u + c];
      blur_plane_f32 (ch_in, ch_out, w, h, (gint) round (radius));
      for (i = 0; i < npix; i++)
        {
          low_rgba[i * 4u + c] = ch_out[i];
          high_rgba[i * 4u + c] = 0.5f + (orig[i * 4u + c] - ch_out[i]);
        }
    }
  for (i = 0; i < npix; i++)
    {
      low_rgba[i * 4u + 3] = orig[i * 4u + 3];
      high_rgba[i * 4u + 3] = orig[i * 4u + 3];
    }

  g_free (ch_in);
  g_free (ch_out);
  g_free (orig);

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Frequency Separation");
  group = gimp_group_layer_new (image);
  gimp_object_set_name (GIMP_OBJECT (group), "Frequency Separation");
  gimp_image_add_layer (image, group, NULL, 0, TRUE);

  low_layer = gimp_layer_new (image, w, h, gimp_image_get_layer_format (image, TRUE),
                              "Low Frequency (Color & Tone)", 1.0, GIMP_LAYER_MODE_NORMAL);
  high_layer = gimp_layer_new (image, w, h, gimp_image_get_layer_format (image, TRUE),
                               "High Frequency (Texture)", 1.0, GIMP_LAYER_MODE_GRAIN_MERGE);
  {
    GeglRectangle rect = { 0, 0, w, h };
    gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (low_layer)),
                     &rect, 0, babl_format ("R'G'B'A float"), low_rgba, GEGL_AUTO_ROWSTRIDE);
    gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (high_layer)),
                     &rect, 0, babl_format ("R'G'B'A float"), high_rgba, GEGL_AUTO_ROWSTRIDE);
  }
  gimp_item_set_offset (GIMP_ITEM (low_layer), ox, oy);
  gimp_item_set_offset (GIMP_ITEM (high_layer), ox, oy);
  gimp_image_add_layer (image, low_layer, group, 0, TRUE);
  gimp_image_add_layer (image, high_layer, group, 0, TRUE);
  gimp_image_undo_group_end (image);

  g_free (low_rgba);
  g_free (high_rgba);

  set_id (r->data, "groupId", "layer", gimp_item_get_id (GIMP_ITEM (group)));
  set_id (r->data, "lowLayerId", "layer", gimp_item_get_id (GIMP_ITEM (low_layer)));
  set_id (r->data, "highLayerId", "layer", gimp_item_get_id (GIMP_ITEM (high_layer)));
  r->doc->revision++;
  return TRUE;
}

gdouble
smoothstep_d (gdouble edge0,
              gdouble edge1,
              gdouble x)
{
  gdouble t;

  if (fabs (edge1 - edge0) < 1e-6)
    return x >= edge1 ? 1.0 : 0.0;
  t = CLAMP ((x - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

gboolean
select_by_range_cmd (Request *r)
{
  GimpImage   *image = r->doc->image;
  const gchar *mode = optional_string (r->args, "mode", "highlights");
  const gchar *target = optional_string (r->args, "target", "selection");
  gdouble      min_v = 0.5, max_v = 1.0, feather = 0.12;
  gboolean     invert = FALSE;
  GimpLayer   *layer = NULL;
  gint         w = gimp_image_get_width (image);
  gint         h = gimp_image_get_height (image);
  guchar      *rgba;
  guchar      *matte;
  gsize        npix, i;

  if (json_object_has_member (r->args, "min") && ! get_number (r->args, "min", &min_v))
    return invalid (r, "min");
  if (json_object_has_member (r->args, "max") && ! get_number (r->args, "max", &max_v))
    return invalid (r, "max");
  if (json_object_has_member (r->args, "feather") &&
      (! get_number (r->args, "feather", &feather) || feather < 0.0 || feather > 0.5))
    return invalid (r, "feather");
  if (json_object_has_member (r->args, "invert") && ! get_bool (r->args, "invert", &invert))
    return invalid (r, "invert");
  if (json_object_has_member (r->args, "layerId"))
    {
      layer = lookup_layer (r, "layerId");
      if (! layer)
        return FALSE;
    }

  if (str_eq (target, "mask") && ! layer)
    return invalid (r, "layerId");

  if (str_eq (target, "mask") && layer && ! gimp_viewable_get_children (GIMP_VIEWABLE (layer)))
    {
      w = gimp_item_get_width (GIMP_ITEM (layer));
      h = gimp_item_get_height (GIMP_ITEM (layer));
      rgba = g_malloc0 ((gsize) w * (gsize) h * 4u);
      {
        GeglRectangle rect = { 0, 0, w, h };
        gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)),
                         &rect, 1.0, babl_format ("R'G'B'A u8"),
                         rgba, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      }
    }
  else
    {
      GeglRectangle rect = { 0, 0, w, h };
      rgba = g_malloc0 ((gsize) w * (gsize) h * 4u);
      gimp_next_projection_read_rgba8_scaled (image, &rect, 1.0, rgba, w * 4);
    }

  npix = (gsize) w * (gsize) h;
  matte = g_malloc (npix);

  for (i = 0; i < npix; i++)
    {
      gdouble rr = rgba[i * 4u + 0] / 255.0;
      gdouble gg = rgba[i * 4u + 1] / 255.0;
      gdouble bb = rgba[i * 4u + 2] / 255.0;
      gdouble aa = rgba[i * 4u + 3] / 255.0;
      gdouble lum = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
      gdouble cmax = MAX (rr, MAX (gg, bb));
      gdouble cmin = MIN (rr, MIN (gg, bb));
      gdouble delta = cmax - cmin;
      gdouble sat = cmax > 1e-6 ? delta / cmax : 0.0;
      gdouble hue = 0.0;
      gdouble v = 0.0;

      if (delta > 1e-6)
        {
          if (cmax == rr)
            hue = 60.0 * fmod ((gg - bb) / delta + 6.0, 6.0);
          else if (cmax == gg)
            hue = 60.0 * ((bb - rr) / delta + 2.0);
          else
            hue = 60.0 * ((rr - gg) / delta + 4.0);
        }

      if (str_eq (mode, "highlights"))
        v = smoothstep_d (0.50 - feather * 0.5, 0.85 + feather * 0.25, lum);
      else if (str_eq (mode, "shadows"))
        v = 1.0 - smoothstep_d (0.15 - feather * 0.25, 0.50 + feather * 0.5, lum);
      else if (str_eq (mode, "midtones"))
        {
          gdouble lo = smoothstep_d (0.15, 0.45, lum);
          gdouble hi = 1.0 - smoothstep_d (0.55, 0.85, lum);
          v = lo * hi;
        }
      else if (str_eq (mode, "luminosity"))
        {
          gdouble lo = smoothstep_d (min_v - feather, min_v + feather * 0.5, lum);
          gdouble hi = 1.0 - smoothstep_d (max_v - feather * 0.5, max_v + feather, lum);
          v = lo * hi;
        }
      else if (str_eq (mode, "skin"))
        {
          gdouble hd = fabs (hue - 24.0);
          if (hd > 180.0) hd = 360.0 - hd;
          v = (1.0 - smoothstep_d (14.0, 32.0 + feather * 40.0, hd)) *
              smoothstep_d (0.10, 0.22, sat) * (1.0 - smoothstep_d (0.72, 0.90, sat)) *
              smoothstep_d (0.18, 0.30, lum);
        }
      else if (str_eq (mode, "sky"))
        {
          gdouble hd = fabs (hue - 210.0);
          if (hd > 180.0) hd = 360.0 - hd;
          v = (1.0 - smoothstep_d (18.0, 38.0 + feather * 45.0, hd)) *
              smoothstep_d (0.15, 0.30, sat) * smoothstep_d (0.25, 0.42, lum);
        }
      else if (str_eq (mode, "hue"))
        {
          gdouble center = (min_v + max_v) * 0.5 * 360.0;
          gdouble half = MAX (5.0, fabs (max_v - min_v) * 0.5 * 360.0);
          gdouble hd = fabs (hue - center);
          if (hd > 180.0) hd = 360.0 - hd;
          v = (1.0 - smoothstep_d (half, half + MAX (8.0, feather * 90.0), hd)) *
              smoothstep_d (0.08, 0.18, sat);
        }
      else
        {
          g_free (rgba);
          g_free (matte);
          return invalid (r, "mode");
        }

      v = CLAMP (v * aa, 0.0, 1.0);
      if (invert)
        v = 1.0 - v;
      matte[i] = (guchar) CLAMP ((gint) round (v * 255.0), 0, 255);
    }

  g_free (rgba);

  if (str_eq (target, "mask"))
    {
      GimpLayerMask *mask;
      GError        *error = NULL;
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_MASK, "Luminosity / Hue Range Mask");
      mask = gimp_layer_get_mask (layer);
      if (! mask)
        {
          mask = gimp_layer_create_mask (layer, GIMP_ADD_MASK_WHITE, NULL);
          if (! mask || ! gimp_layer_add_mask (layer, mask, FALSE, TRUE, &error))
            {
              gimp_image_undo_group_end (image);
              g_free (matte);
              return native_error (r, error, "layerId");
            }
        }
      gimp_drawable_push_undo (GIMP_DRAWABLE (mask), "Range mask", NULL, 0, 0, w, h);
      {
        GeglRectangle rect = { 0, 0, w, h };
        gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (mask)),
                         &rect, 0, babl_format ("Y u8"), matte, GEGL_AUTO_ROWSTRIDE);
      }
      gimp_drawable_update (GIMP_DRAWABLE (mask), 0, 0, w, h);
      gimp_image_undo_group_end (image);
    }
  else
    {
      GimpChannel *sel = gimp_image_get_mask (image);
      gimp_drawable_push_undo (GIMP_DRAWABLE (sel), "Range selection", NULL, 0, 0, w, h);
      {
        GeglRectangle rect = { 0, 0, w, h };
        gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (sel)),
                         &rect, 0, babl_format ("Y u8"), matte, GEGL_AUTO_ROWSTRIDE);
      }
      gimp_drawable_update (GIMP_DRAWABLE (sel), 0, 0, w, h);
    }

  g_free (matte);
  r->doc->revision++;
  return TRUE;
}

typedef struct
{
  gint    size;
  gfloat *table; /* size*size*size*3 RGB floats */
} CubeLut3D;

static gboolean
load_cube_lut (const gchar *path,
               CubeLut3D   *out)
{
  g_autofree gchar *contents = NULL;
  gsize             len = 0;
  gchar           **lines;
  gint              size = 0;
  gsize             count = 0, expected = 0;
  gfloat           *table = NULL;
  gint              i;

  if (! g_file_get_contents (path, &contents, &len, NULL))
    return FALSE;
  lines = g_strsplit (contents, "\n", -1);
  for (i = 0; lines && lines[i]; i++)
    {
      gchar *line = g_strstrip (lines[i]);
      if (! *line || line[0] == '#')
        continue;
      if (g_str_has_prefix (line, "LUT_3D_SIZE"))
        {
          size = atoi (line + 11);
          if (table || size < 2 || size > 129)
            {
              g_strfreev (lines);
              g_free (table);
              return FALSE;
            }
          expected = (gsize) size * (gsize) size * (gsize) size;
          table = g_malloc0 (expected * 3u * sizeof (gfloat));
          continue;
        }
      if (g_ascii_isalpha ((guchar) line[0]))
        continue;
      if (table && count < expected)
        {
          gdouble rv = 0, gv = 0, bv = 0;
          if (sscanf (line, "%lf %lf %lf", &rv, &gv, &bv) == 3)
            {
              table[count * 3u + 0] = (gfloat) CLAMP (rv, 0.0, 1.0);
              table[count * 3u + 1] = (gfloat) CLAMP (gv, 0.0, 1.0);
              table[count * 3u + 2] = (gfloat) CLAMP (bv, 0.0, 1.0);
              count++;
            }
        }
    }
  g_strfreev (lines);
  if (! table || count < expected)
    {
      g_free (table);
      return FALSE;
    }
  out->size = size;
  out->table = table;
  return TRUE;
}

static void
eval_cube_lut (const CubeLut3D *lut,
               gdouble          r,
               gdouble          g,
               gdouble          b,
               gdouble         *ro,
               gdouble         *go,
               gdouble         *bo)
{
  gint    n = lut->size;
  gdouble fr = CLAMP (r, 0.0, 1.0) * (n - 1);
  gdouble fg = CLAMP (g, 0.0, 1.0) * (n - 1);
  gdouble fb = CLAMP (b, 0.0, 1.0) * (n - 1);
  gint    r0 = (gint) floor (fr), r1 = MIN (n - 1, r0 + 1);
  gint    g0 = (gint) floor (fg), g1 = MIN (n - 1, g0 + 1);
  gint    b0 = (gint) floor (fb), b1 = MIN (n - 1, b0 + 1);
  gdouble dr = fr - r0, dg = fg - g0, db = fb - b0;
  gint    c;
  gdouble out[3] = { 0, 0, 0 };

  for (c = 0; c < 3; c++)
    {
      #define LIDX(ri, gi, bi) (lut->table[(((gsize) (bi) * n + (gi)) * n + (ri)) * 3u + c])
      gdouble c00 = LIDX (r0, g0, b0) * (1.0 - dr) + LIDX (r1, g0, b0) * dr;
      gdouble c10 = LIDX (r0, g1, b0) * (1.0 - dr) + LIDX (r1, g1, b0) * dr;
      gdouble c01 = LIDX (r0, g0, b1) * (1.0 - dr) + LIDX (r1, g0, b1) * dr;
      gdouble c11 = LIDX (r0, g1, b1) * (1.0 - dr) + LIDX (r1, g1, b1) * dr;
      gdouble c0 = c00 * (1.0 - dg) + c10 * dg;
      gdouble c1 = c01 * (1.0 - dg) + c11 * dg;
      out[c] = c0 * (1.0 - db) + c1 * db;
      #undef LIDX
    }
  *ro = out[0];
  *go = out[1];
  *bo = out[2];
}

static void
eval_preset_lut (const gchar *preset,
                 gdouble      r,
                 gdouble      g,
                 gdouble      b,
                 gdouble     *ro,
                 gdouble     *go,
                 gdouble     *bo)
{
  gdouble lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  gdouble nr = r, ng = g, nb = b;

  if (str_eq (preset, "teal-orange"))
    {
      gdouble sh = 1.0 - smoothstep_d (0.15, 0.65, lum);
      gdouble hi = smoothstep_d (0.35, 0.85, lum);
      nr = r + hi * 0.14 - sh * 0.09;
      ng = g + hi * 0.03 + sh * 0.03;
      nb = b - hi * 0.12 + sh * 0.14;
      nr = (nr - 0.5) * 1.12 + 0.5;
      ng = (ng - 0.5) * 1.10 + 0.5;
      nb = (nb - 0.5) * 1.12 + 0.5;
    }
  else if (str_eq (preset, "kodak-portra"))
    {
      nr = 0.03 + r * 0.96 + smoothstep_d (0.2, 0.8, lum) * 0.05;
      ng = 0.03 + g * 0.95 + 0.015;
      nb = 0.05 + b * 0.88;
    }
  else if (str_eq (preset, "fuji-velvia"))
    {
      gdouble sat = 1.38;
      nr = lum + (r - lum) * sat;
      ng = lum + (g - lum) * sat * 1.04;
      nb = lum + (b - lum) * sat * 1.06;
      nr = pow (CLAMP (nr, 0.0, 1.0), 1.05);
      ng = pow (CLAMP (ng, 0.0, 1.0), 1.02);
      nb = pow (CLAMP (nb, 0.0, 1.0), 1.06);
    }
  else if (str_eq (preset, "matte-film"))
    {
      nr = 0.08 + r * 0.84;
      ng = 0.075 + g * 0.83;
      nb = 0.09 + b * 0.80;
    }
  else if (str_eq (preset, "noir-bw"))
    {
      gdouble bw = 0.34 * r + 0.56 * g + 0.10 * b;
      bw = smoothstep_d (0.04, 0.96, bw);
      bw = pow (CLAMP (bw, 0.0, 1.0), 1.08);
      nr = bw; ng = bw; nb = bw * 1.02;
    }
  else if (str_eq (preset, "bleach-bypass"))
    {
      gdouble s = 0.42;
      nr = lum + (r - lum) * s;
      ng = lum + (g - lum) * s;
      nb = lum + (b - lum) * s;
      nr = (nr - 0.5) * 1.38 + 0.5;
      ng = (ng - 0.5) * 1.38 + 0.5;
      nb = (nb - 0.5) * 1.34 + 0.52;
    }

  *ro = CLAMP (nr, 0.0, 1.0);
  *go = CLAMP (ng, 0.0, 1.0);
  *bo = CLAMP (nb, 0.0, 1.0);
}

gboolean
apply_lut_cmd (Request   *r,
               GimpLayer *layer)
{
  GimpImage     *image = r->doc->image;
  const gchar   *preset = optional_string (r->args, "preset", NULL);
  const gchar   *cube_path = optional_string (r->args, "cubePath", NULL);
  const gchar   *comp = optional_string (r->args, "component", "layer");
  gboolean       target_mask = FALSE;
  GimpLayerMask *target_layer_mask = NULL;
  gdouble        strength = 1.0;
  gboolean       as_new = TRUE;
  CubeLut3D      lut = { 0, NULL };
  gboolean       has_cube = FALSE;
  gint           w, h, ox = 0, oy = 0;
  gfloat        *rgba;
  gsize          npix, i;
  const gchar   *label = "3D LUT Grade";

  if (! preset && ! cube_path)
    return invalid (r, "preset");
  if (g_strcmp0 (comp, "mask") == 0)
    {
      target_layer_mask = gimp_layer_get_mask (layer);
      if (! target_layer_mask)
        return fail (r, "INVALID_TARGET", "Layer does not have a mask", "component");
      target_mask = TRUE;
    }
  else if (g_strcmp0 (comp, "layer") != 0)
    return invalid (r, "component");
  if (json_object_has_member (r->args, "strength") &&
      (! get_number (r->args, "strength", &strength) || strength < 0.0 || strength > 1.0))
    return invalid (r, "strength");
  if (json_object_has_member (r->args, "asNewLayer") &&
      ! get_bool (r->args, "asNewLayer", &as_new))
    return invalid (r, "asNewLayer");
  if (! as_new && ! target_mask && gimp_viewable_get_children (GIMP_VIEWABLE (layer)))
    return fail (r, "UNSUPPORTED_TARGET",
                 "Cannot apply a 3D LUT in-place to a layer group; enable 'as new layer' instead",
                 "layerId");
  if (! as_new && gimp_item_is_content_locked (
        target_mask ? GIMP_ITEM (target_layer_mask) : GIMP_ITEM (layer), NULL))
    return fail (r, "TARGET_LOCKED",
                 target_mask ? "Layer mask content is locked" : "Layer content is locked",
                 target_mask ? "component" : "layerId");

  if (cube_path)
    {
      if (! g_path_is_absolute (cube_path) || ! load_cube_lut (cube_path, &lut))
        return fail (r, "INVALID_ARGUMENT", "Could not parse .cube 3D LUT file", "cubePath");
      has_cube = TRUE;
      label = g_path_get_basename (cube_path);
    }
  else
    {
      label = preset;
    }

  if (target_mask && ! as_new)
    {
      GeglBuffer *mbuf = gimp_drawable_get_buffer (GIMP_DRAWABLE (target_layer_mask));
      GeglRectangle rect;
      w = gegl_buffer_get_width (mbuf);
      h = gegl_buffer_get_height (mbuf);
      gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
      rect.x = 0; rect.y = 0; rect.width = w; rect.height = h;
      rgba = g_new (gfloat, (gsize) w * (gsize) h * 4u);
      gegl_buffer_get (mbuf, &rect, 1.0, babl_format ("R'G'B'A float"),
                       rgba, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
    }
  else if (gimp_viewable_get_children (GIMP_VIEWABLE (layer)))
    {
      GeglRectangle rect;
      w = gimp_image_get_width (image);
      h = gimp_image_get_height (image);
      rect.x = 0; rect.y = 0; rect.width = w; rect.height = h;
      rgba = g_new (gfloat, (gsize) w * (gsize) h * 4u);
      flush_projection (image);
      gegl_buffer_get (gimp_pickable_get_buffer (GIMP_PICKABLE (gimp_image_get_projection (image))),
                       &rect, 1.0, babl_format ("R'G'B'A float"), rgba,
                       GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
    }
  else
    {
      w = gimp_item_get_width (GIMP_ITEM (layer));
      h = gimp_item_get_height (GIMP_ITEM (layer));
      gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
      rgba = g_new (gfloat, (gsize) w * (gsize) h * 4u);
      {
        GeglRectangle rect = { 0, 0, w, h };
        gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)),
                         &rect, 1.0, babl_format ("R'G'B'A float"),
                         rgba, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      }
    }

  npix = (gsize) w * (gsize) h;
  for (i = 0; i < npix; i++)
    {
      gfloat *pixel = rgba + i * 4u;
      gdouble sr, sg, sb, dr, dg, db;
      gdouble mix = as_new ? 1.0 : strength;

      if (! isfinite (pixel[0]) || ! isfinite (pixel[1]) || ! isfinite (pixel[2]))
        continue;
      /* Apply the LUT's delta at the domain boundary to preserve HDR excursions. */
      sr = CLAMP (pixel[0], 0.0, 1.0);
      sg = CLAMP (pixel[1], 0.0, 1.0);
      sb = CLAMP (pixel[2], 0.0, 1.0);
      if (has_cube)
        eval_cube_lut (&lut, sr, sg, sb, &dr, &dg, &db);
      else
        eval_preset_lut (preset, sr, sg, sb, &dr, &dg, &db);

      pixel[0] += (dr - sr) * mix;
      pixel[1] += (dg - sg) * mix;
      pixel[2] += (db - sb) * mix;
    }

  g_free (lut.table);

  if (as_new)
    {
      g_autofree gchar *layer_name = g_strdup_printf ("LUT · %s", label);
      GimpLayer        *out_layer;
      GimpLayerMask    *mask;
      GimpItem         *pitem = gimp_item_get_parent (GIMP_ITEM (layer));
      GimpLayer        *parent = (pitem && GIMP_IS_LAYER (pitem)) ? GIMP_LAYER (pitem) : NULL;
      gint              pos = MAX (0, gimp_item_get_index (GIMP_ITEM (layer)));

      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Apply 3D LUT");
      out_layer = gimp_layer_new (image, w, h, gimp_image_get_layer_format (image, TRUE),
                                  layer_name, strength, GIMP_LAYER_MODE_NORMAL);
      {
        GeglRectangle rect = { 0, 0, w, h };
        gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (out_layer)),
                         &rect, 0, babl_format ("R'G'B'A float"), rgba, GEGL_AUTO_ROWSTRIDE);
      }
      gimp_item_set_offset (GIMP_ITEM (out_layer), ox, oy);
      gimp_image_add_layer (image, out_layer, parent, pos, TRUE);
      mask = gimp_layer_create_mask (out_layer, GIMP_ADD_MASK_WHITE, NULL);
      if (mask)
        gimp_layer_add_mask (out_layer, mask, FALSE, TRUE, NULL);
      gimp_image_undo_group_end (image);
      set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (out_layer)));
    }
  else
    {
      GimpDrawable *drawable = target_mask ? GIMP_DRAWABLE (target_layer_mask) : GIMP_DRAWABLE (layer);
      GeglBuffer   *buffer;
      gint          stride = w * 4 * sizeof (gfloat);

      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD,
                                   target_mask ? "Apply 3D LUT to mask" : "Apply 3D LUT");
      if (! target_mask && GIMP_IS_TEXT_LAYER (layer))
        rasterize_layer_content (layer);
      buffer = gimp_drawable_get_buffer (drawable);

      w = MIN (w, MIN (gimp_item_get_width (GIMP_ITEM (drawable)), gegl_buffer_get_width (buffer)));
      h = MIN (h, MIN (gimp_item_get_height (GIMP_ITEM (drawable)), gegl_buffer_get_height (buffer)));
      gimp_drawable_push_undo (drawable, target_mask ? "Apply 3D LUT to mask" : "Apply 3D LUT", NULL, 0, 0, w, h);
      {
        GeglRectangle rect = { 0, 0, w, h };
        gegl_buffer_set (buffer,
                         &rect, 0, babl_format ("R'G'B'A float"), rgba, stride);
      }
      gimp_drawable_update (drawable, 0, 0, w, h);
      gimp_image_undo_group_end (image);
      set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
    }

  if (has_cube)
    g_free ((gchar *) label);
  g_free (rgba);
  r->doc->revision++;
  return TRUE;
}
