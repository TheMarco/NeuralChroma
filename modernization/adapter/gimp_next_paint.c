/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include "gimp_next_request.h"

static gboolean
parse_coords (JsonNode   *node,
              GimpCoords *coords,
              guint32    *time_ms)
{
  GimpCoords  defaults = GIMP_COORDS_DEFAULT_VALUES;
  JsonObject *point;
  gint64      time;

  if (! node || ! JSON_NODE_HOLDS_OBJECT (node))
    return FALSE;

  point = json_node_get_object (node);
  *coords = defaults;
  if (! get_number (point, "x", &coords->x) ||
      ! get_number (point, "y", &coords->y) ||
      ! get_number (point, "pressure", &coords->pressure) ||
      fabs (coords->x) > GIMP_MAX_IMAGE_SIZE || fabs (coords->y) > GIMP_MAX_IMAGE_SIZE ||
      coords->pressure < 0.0 || coords->pressure > 1.0 ||
      (json_object_has_member (point, "xtilt") &&
       (! get_number (point, "xtilt", &coords->xtilt) || fabs (coords->xtilt) > 1.0)) ||
      (json_object_has_member (point, "ytilt") &&
       (! get_number (point, "ytilt", &coords->ytilt) || fabs (coords->ytilt) > 1.0)))
    return FALSE;

  if (time_ms)
    {
      if (! get_int (point, "timeMs", &time) || time < 0 || time > G_MAXUINT32)
        return FALSE;
      *time_ms = time;
    }
  return TRUE;
}

gboolean
parse_paint_preset (Request *r, GimpNextPaintExtra *extra)
{
  JsonNode    *node = json_object_get_member (r->args, "brushPreset");
  JsonObject  *preset;
  gboolean     sampled;
  struct { const gchar *key; gdouble *value; gdouble min, max; } fields[] = {
    { "spacing", &extra->spacing, 0.02, 4.0 },
    { "angle", &extra->angle, -360, 360 },
    { "roundness", &extra->roundness, 5, 100 },
    { "scatter", &extra->scatter, 0, 1000 },
    { "sizeJitter", &extra->size_jitter, 0, 100 },
    { "opacityJitter", &extra->opacity_jitter, 0, 100 }
  };

  if (! node) return TRUE;
  if (! JSON_NODE_HOLDS_OBJECT (node)) return invalid (r, "brushPreset");
  preset = json_node_get_object (node);
  if (! get_bool (preset, "sampled", &sampled) || ! get_bool (preset, "pressureSize", &extra->pressure_size))
    return invalid (r, "brushPreset");
  for (guint i = 0; i < G_N_ELEMENTS (fields); i++)
    if (! get_number (preset, fields[i].key, fields[i].value) ||
        *fields[i].value < fields[i].min || *fields[i].value > fields[i].max)
      return invalid (r, fields[i].key);

  extra->size_mid = extra->opacity_mid = 50;
  if (json_object_has_member (preset, "transfer"))
    {
      JsonNode *transfer = json_object_get_member (preset, "transfer");
      JsonObject *o;
      const gchar *keys[] = {"sizeMin","sizeMid","opacityMin","opacityMid"};
      gdouble *values[] = {&extra->size_min,&extra->size_mid,&extra->opacity_min,&extra->opacity_mid};
      if (! JSON_NODE_HOLDS_OBJECT (transfer)) return invalid (r,"transfer");
      o = json_node_get_object (transfer);
      for (guint k=0;k<G_N_ELEMENTS (keys);k++)
        if (json_object_has_member (o,keys[k]) &&
            (! get_number (o,keys[k],values[k]) || *values[k]<0 || *values[k]>100))
          return invalid (r,keys[k]);
      if ((json_object_has_member (o,"tiltSize") && ! get_bool (o,"tiltSize",&extra->tilt_size)) ||
          (json_object_has_member (o,"tiltAngle") && ! get_bool (o,"tiltAngle",&extra->tilt_angle)))
        return invalid (r,"transfer");
    }
  if (sampled)
    {
      gint64 width, height;
      const gchar *mask = get_string (preset, "mask");
      gsize length;
      g_autofree guchar *data = NULL;

      if (! get_int (preset, "width", &width) || width < 1 || width > 1024 ||
          ! get_int (preset, "height", &height) || height < 1 || height > 1024 ||
          ! mask || strlen (mask) != (gsize) ((width * height + 2) / 3) * 4)
        return invalid (r, "mask");
      data = g_base64_decode (mask, &length);
      if (! data || length != (gsize) width * height) return invalid (r, "mask");
      extra->width = width;
      extra->height = height;
      if (json_object_has_member (preset,"texture") && str_eq (r->command,"paint.begin"))
        {
          JsonNode *tn = json_object_get_member (preset,"texture");
          JsonObject *t = JSON_NODE_HOLDS_OBJECT (tn) ? json_node_get_object (tn) : NULL;
          const gchar *encoded = t ? get_string (t,"mask") : NULL;
          gint64 tw, th;
          gsize size;
          g_autofree guchar *texture = NULL;
          if (! encoded || ! get_int (t,"width",&tw) || tw < 1 || tw > 1024 ||
              ! get_int (t,"height",&th) || th < 1 || th > 1024 ||
              strlen (encoded) != (gsize) ((tw * th + 2) / 3) * 4 ||
              ! get_bool (t,"fixed",&extra->texture_fixed) ||
              ! get_number (t,"repeat",&extra->texture_repeat) || extra->texture_repeat < 1 || extra->texture_repeat > 32 ||
              ! get_number (t,"depth",&extra->texture_depth) || extra->texture_depth < 0 || extra->texture_depth > 1 ||
              ! get_number (t,"motion",&extra->texture_motion) || extra->texture_motion < 0 || extra->texture_motion > 1)
            return invalid (r,"texture");
          texture = g_base64_decode (encoded,&size);
          if (! texture || size != (gsize) tw * th) return invalid (r,"texture");
          extra->texture_width = tw;
          extra->texture_height = th;
          data = g_realloc (data,length + size);
          memcpy (data + length,texture,size);
          length += size;
        }
      extra->mask = g_bytes_new_take (g_steal_pointer (&data), length);
    }
  return TRUE;
}

gboolean
paint_begin (Request   *r,
             GimpLayer *layer)
{
  const gchar         *name = optional_string (r->args, "tool", "brush");
  GimpNextPaintTool    tool = GIMP_NEXT_BRUSH;
  GimpNextPaintSource  source = { NULL, 0, 0, TRUE, FALSE };
  GimpItem            *target;
  GimpCoords           coords;
  gdouble              size, hardness;
  gboolean             pressure;
  const gchar         *color = "#ff00ff";
  GimpNextPaintExtra   extra = { .opacity = 1.0, .dodge_range = 1, .exposure = 50.0, .rate = 50.0 };
  GError              *error = NULL;

  if (json_object_has_member (r->args, "maskTarget"))
    {
      target = GIMP_ITEM (find_alpha_channel (r->doc->image, get_string (r->args, "maskTarget"), TRUE));
      if (! target || gimp_item_is_content_locked (target, NULL))
        return fail (r, "INVALID_TARGET", "Mask is missing or locked", "maskTarget");
      if (! str_eq (name, "brush") && ! str_eq (name, "pencil") && ! str_eq (name, "eraser"))
        return invalid (r, "tool");
    }
  else
    target = component (r, layer);
  if (! target)
    return FALSE;
  if (is_live_adjustment (target))
    return fail (r, "INVALID_TARGET", "Paint the adjustment mask or rasterize the layer first", "component");
  if (gimp_viewable_get_children (GIMP_VIEWABLE (target)))
    return fail (r, "INVALID_TARGET", "Cannot paint a layer group", "component");
  if (g_strcmp0 (name, "pencil") == 0)
    tool = GIMP_NEXT_PENCIL;
  else if (g_strcmp0 (name, "eraser") == 0)
    {
      if (target == GIMP_ITEM (layer) && ! gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)))
        return fail (r, "NO_ALPHA_CHANNEL",
                     "Layer has no alpha channel; add an alpha channel before erasing to transparency",
                     "layerId");
      if (target == GIMP_ITEM (layer) && gimp_layer_is_alpha_locked (layer, NULL))
        return fail (r, "TARGET_LOCKED", "Unlock transparency before erasing pixels", "layerId");
      tool = GIMP_NEXT_ERASER;
    }
  else if (g_strcmp0 (name, "dodge") == 0)
    tool = GIMP_NEXT_DODGE;
  else if (g_strcmp0 (name, "burn") == 0)
    tool = GIMP_NEXT_BURN;
  else if (g_strcmp0 (name, "smudge") == 0)
    tool = GIMP_NEXT_SMUDGE;
  else if (g_strcmp0 (name, "clone") == 0 || g_strcmp0 (name, "heal") == 0)
    {
      GimpLayer *src = layer;
      gdouble    x, y;

      if (GIMP_IS_GROUP_LAYER (layer))
        return fail (r, "INVALID_TARGET", "Cannot retouch a layer group", "layerId");
      if (! get_number (r->args, "sourceX", &x) || fabs (x) > GIMP_MAX_IMAGE_SIZE ||
          ! get_number (r->args, "sourceY", &y) || fabs (y) > GIMP_MAX_IMAGE_SIZE)
        return invalid (r, "source");
      if (json_object_has_member (r->args, "aligned") &&
          ! get_bool (r->args, "aligned", &source.aligned))
        return invalid (r, "aligned");
      if (json_object_has_member (r->args, "sampleMerged") &&
          ! get_bool (r->args, "sampleMerged", &source.sample_merged))
        return invalid (r, "sampleMerged");
      if (json_object_has_member (r->args, "sourceLayerId"))
        src = lookup_layer (r, "sourceLayerId");
      if (! src)
        return FALSE;
      source.drawable = GIMP_DRAWABLE (src);
      source.x = floor (x);
      source.y = floor (y);
      tool = str_eq (name, "clone") ? GIMP_NEXT_CLONE : GIMP_NEXT_HEAL;
    }
  else if (g_strcmp0 (name, "brush") != 0)
    return invalid (r, "tool");
  if (! get_number (r->args, "brushSize", &size) ||
      ! get_number (r->args, "hardness", &hardness) ||
      ! get_bool (r->args, "pressureToOpacity", &pressure))
    return invalid (r, "brush");
  if (! parse_coords (json_object_get_member (r->args, "coords"), &coords, NULL))
    return invalid (r, "coords");
  if (json_object_has_member (r->args, "colorHex"))
    color = get_string (r->args, "colorHex");
  if (json_object_has_member (r->args, "opacity"))
    {
      gdouble op = 1.0;
      if (! get_number (r->args, "opacity", &op) || op < 0.0 || op > 1.0)
        return invalid (r, "opacity");
      extra.opacity = op;
      extra.explicit_opacity = TRUE;
    }
  if (json_object_has_member (r->args, "dodgeRange"))
    {
      const gchar *rng = get_string (r->args, "dodgeRange");
      if (str_eq (rng, "shadows"))
        extra.dodge_range = 0;
      else if (str_eq (rng, "midtones"))
        extra.dodge_range = 1;
      else if (str_eq (rng, "highlights"))
        extra.dodge_range = 2;
      else
        return invalid (r, "dodgeRange");
    }
  if (json_object_has_member (r->args, "exposure"))
    {
      gdouble exp_v = 50.0;
      if (! get_number (r->args, "exposure", &exp_v) || exp_v < 1.0 || exp_v > 100.0)
        return invalid (r, "exposure");
      extra.exposure = exp_v;
    }
  if (json_object_has_member (r->args, "rate"))
    {
      gdouble rate_v = 50.0;
      if (! get_number (r->args, "rate", &rate_v) || rate_v < 0.0 || rate_v > 100.0)
        return invalid (r, "rate");
      extra.rate = rate_v;
    }

  if (json_object_has_member (r->args,"flow") &&
      (! get_number (r->args,"flow",&extra.flow) || extra.flow < 0 || extra.flow > 100))
    return invalid (r,"flow");
  if (json_object_has_member (r->args,"loadLength") &&
      (! get_number (r->args,"loadLength",&extra.load_length) ||
       extra.load_length < 0 || extra.load_length > 32767))
    return invalid (r,"loadLength");
  if (json_object_has_member (r->args, "rgbChannel"))
    {
      const gchar *channel = get_string (r->args, "rgbChannel");

      if (target != GIMP_ITEM (layer) || ! gimp_drawable_is_rgb (GIMP_DRAWABLE (target)) ||
          (tool != GIMP_NEXT_BRUSH && tool != GIMP_NEXT_PENCIL))
        return invalid (r, "rgbChannel");
      if (str_eq (channel, "red"))
        extra.rgb_component_mask = GIMP_COMPONENT_MASK_RED;
      else if (str_eq (channel, "green"))
        extra.rgb_component_mask = GIMP_COMPONENT_MASK_GREEN;
      else if (str_eq (channel, "blue"))
        extra.rgb_component_mask = GIMP_COMPONENT_MASK_BLUE;
      else
        return invalid (r, "rgbChannel");
    }
  if (! parse_paint_preset (r, &extra)) return FALSE;
  r->doc->paint = gimp_next_paint_begin_ex (r->worker->session, r->doc->image,
                                            GIMP_DRAWABLE (target), tool, &source,
                                            size, hardness, pressure, color, &coords,
                                            &extra, &error);
  if (! r->doc->paint)
    {
      g_clear_pointer (&extra.mask, g_bytes_unref);
      return native_error (r, error, "component");
    }
  r->doc->paint_drawable = GIMP_DRAWABLE (target);
  r->doc->paint_tool = tool;
  r->doc->paint_source = source;
  r->doc->paint_size = size;
  r->doc->paint_hardness = hardness;
  r->doc->paint_pressure = pressure;
  g_free (r->doc->paint_color);
  r->doc->paint_color = g_strdup (color);
  r->doc->paint_extra = extra;
  start_interaction (r, "strokeId", "stroke");
  return TRUE;
}

static gboolean
paint_append (Request *r)
{
  typedef struct
  {
    GimpCoords coords;
    guint32    time;
  } Point;

  JsonNode         *node = json_object_get_member (r->args, "points");
  JsonArray        *points;
  g_autofree Point *batch = NULL;
  guint             i, count;

  if (! node || ! JSON_NODE_HOLDS_ARRAY (node))
    return invalid (r, "points");

  points = json_node_get_array (node);
  count = json_array_get_length (points);
  batch = g_new (Point, count);
  for (i = 0; i < count; i++)
    {
      if (! parse_coords (json_array_get_element (points, i), &batch[i].coords, &batch[i].time))
        return invalid (r, "points");
    }
  for (i = 0; i < count; i++)
    gimp_next_paint_append (r->doc->paint, &batch[i].coords, batch[i].time);
  return TRUE;
}

static void
commit_paint_part (Document *doc, GimpNextPaint *tx, const gchar *label, gboolean *changed)
{
  if (! gimp_next_paint_finish_dabs (tx))
    {
      gimp_next_paint_cancel (tx);
      return;
    }
  if (! *changed && label)
    gimp_image_undo_group_start (doc->image, GIMP_UNDO_GROUP_PAINT, label);
  gimp_next_paint_commit (tx);
  *changed = TRUE;
}

gboolean
paint_command (Request *r)
{
  Document *doc = r->doc;

  if (! check_interaction (r, "strokeId", doc->paint != NULL))
    return FALSE;
  if (str_eq (r->command, "paint.append"))
    return paint_append (r);

  if (str_eq (r->command, "paint.cancel"))
    {
      cancel_interaction (doc);
      json_object_set_boolean_member (r->data, "canceled", TRUE);
    }
  else
    {
      JsonNode *replicas_node = json_object_get_member (r->args, "replicas");
      JsonArray *replicas = (replicas_node && JSON_NODE_HOLDS_ARRAY (replicas_node))
                            ? json_node_get_array (replicas_node) : NULL;
      guint n_replicas = replicas ? json_array_get_length (replicas) : 0;

      GimpItem *item = GIMP_ITEM (doc->paint_drawable);
      gboolean shape = gimp_item_parasite_find (item, SHAPE_PARASITE_NAME) != NULL;
      gboolean changed = FALSE;
      const gchar *label = n_replicas ? "Symmetry stroke" : shape ? "Paint on shape" : NULL;

      commit_paint_part (doc, g_steal_pointer (&doc->paint), label, &changed);
      if (n_replicas > 0 && doc->paint_drawable != NULL && doc->paint_color != NULL)
        {
          guint k;
          for (k = 0; k < n_replicas; k++)
            {
              JsonNode *stroke_node = json_array_get_element (replicas, k);
              JsonArray *pts;
              guint n_pts, j;
              GimpCoords first;
              GError *err = NULL;
              GimpNextPaint *rep_tx;

              if (! stroke_node || ! JSON_NODE_HOLDS_ARRAY (stroke_node))
                continue;
              pts = json_node_get_array (stroke_node);
              n_pts = json_array_get_length (pts);
              if (n_pts == 0)
                continue;
              if (! parse_coords (json_array_get_element (pts, 0), &first, NULL))
                continue;
              rep_tx = gimp_next_paint_begin_ex (r->worker->session, doc->image,
                                                 doc->paint_drawable, doc->paint_tool,
                                                 &doc->paint_source, doc->paint_size,
                                                 doc->paint_hardness, doc->paint_pressure,
                                                 doc->paint_color, &first,
                                                 &doc->paint_extra, &err);
              if (! rep_tx)
                {
                  g_clear_error (&err);
                  continue;
                }
              for (j = 1; j < n_pts; j++)
                {
                  GimpCoords c;
                  guint32 t_ms = j * 8;
                  JsonNode *pt_node = json_array_get_element (pts, j);
                  if (parse_coords (pt_node, &c, &t_ms) || parse_coords (pt_node, &c, NULL))
                    gimp_next_paint_append (rep_tx, &c, t_ms);
                }
              commit_paint_part (doc, rep_tx, label, &changed);
            }
        }
      if (changed && shape)
        gimp_item_parasite_detach (item, SHAPE_PARASITE_NAME, TRUE);
      if (changed && label)
        gimp_image_undo_group_end (doc->image);
      doc->paint_drawable = NULL;
      g_clear_pointer (&doc->paint_color, g_free);
      g_clear_pointer (&doc->paint_extra.mask, g_bytes_unref);
      g_clear_pointer (&doc->interaction, g_free);
      if (changed) doc->revision++;
      json_object_set_boolean_member (r->data, "committed", TRUE);
    }
  return TRUE;
}
