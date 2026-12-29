/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include "gimp_next_request.h"

static void
cairo_rounded_rect (cairo_t *cr,
                    gdouble  x,
                    gdouble  y,
                    gdouble  w,
                    gdouble  h,
                    gdouble  radius)
{
  gdouble r = MIN (radius, MIN (w * 0.5, h * 0.5));

  if (r <= 0.5)
    {
      cairo_rectangle (cr, x, y, w, h);
      return;
    }
  cairo_new_sub_path (cr);
  cairo_arc (cr, x + w - r, y + r, r, -G_PI * 0.5, 0.0);
  cairo_arc (cr, x + w - r, y + h - r, r, 0.0, G_PI * 0.5);
  cairo_arc (cr, x + r, y + h - r, r, G_PI * 0.5, G_PI);
  cairo_arc (cr, x + r, y + r, r, G_PI, G_PI * 1.5);
  cairo_close_path (cr);
}

typedef struct
{
  const gchar *p;
} SvgPathCursor;

static void
svg_skip_ws_comma (SvgPathCursor *c)
{
  while (*c->p && (*c->p == ' ' || *c->p == '\t' || *c->p == '\r' || *c->p == '\n' || *c->p == ','))
    c->p++;
}

static gboolean
svg_next_is_number (const SvgPathCursor *c)
{
  const gchar *q = c->p;
  while (*q && (*q == ' ' || *q == '\t' || *q == '\r' || *q == '\n' || *q == ','))
    q++;
  return (*q >= '0' && *q <= '9') || *q == '-' || *q == '+' || *q == '.';
}

static gboolean
svg_read_number (SvgPathCursor *c,
                 gdouble       *out)
{
  gchar *end = NULL;
  svg_skip_ws_comma (c);
  if (! ((*c->p >= '0' && *c->p <= '9') || *c->p == '-' || *c->p == '+' || *c->p == '.'))
    return FALSE;
  *out = g_ascii_strtod (c->p, &end);
  if (! end || end == c->p || ! isfinite (*out))
    return FALSE;
  c->p = end;
  return TRUE;
}

static gboolean
svg_read_flag (SvgPathCursor *c,
               gint          *out)
{
  svg_skip_ws_comma (c);
  if (*c->p == '0' || *c->p == '1')
    {
      *out = (*c->p == '1') ? 1 : 0;
      c->p++;
      return TRUE;
    }
  return FALSE;
}

static void
cairo_svg_arc_to (cairo_t *cr,
                  gdouble  x1,
                  gdouble  y1,
                  gdouble  rx,
                  gdouble  ry,
                  gdouble  phi_deg,
                  gint     large_arc,
                  gint     sweep,
                  gdouble  x2,
                  gdouble  y2)
{
  gdouble phi, cos_p, sin_p, dx2, dy2, x1p, y1p, rx2, ry2, x1p2, y1p2;
  gdouble lambda, num, den, sq, coef, cxp, cyp, cx, cy;
  gdouble ux, uy, vx, vy, theta1, dtheta, seg_delta;
  gint    n_segs, i;

  if (fabs (x1 - x2) < 1e-6 && fabs (y1 - y2) < 1e-6)
    return;
  rx = fabs (rx);
  ry = fabs (ry);
  if (rx < 1e-6 || ry < 1e-6)
    {
      cairo_line_to (cr, x2, y2);
      return;
    }

  phi = phi_deg * G_PI / 180.0;
  cos_p = cos (phi);
  sin_p = sin (phi);
  dx2 = (x1 - x2) * 0.5;
  dy2 = (y1 - y2) * 0.5;
  x1p = cos_p * dx2 + sin_p * dy2;
  y1p = -sin_p * dx2 + cos_p * dy2;

  rx2 = rx * rx;
  ry2 = ry * ry;
  x1p2 = x1p * x1p;
  y1p2 = y1p * y1p;
  lambda = x1p2 / rx2 + y1p2 / ry2;
  if (lambda > 1.0)
    {
      gdouble s = sqrt (lambda);
      rx *= s;
      ry *= s;
      rx2 = rx * rx;
      ry2 = ry * ry;
    }

  den = rx2 * y1p2 + ry2 * x1p2;
  num = MAX (0.0, rx2 * ry2 - den);
  sq = (den > 1e-12) ? sqrt (num / den) : 0.0;
  coef = (large_arc == sweep) ? -sq : sq;
  cxp = coef * (rx * y1p / ry);
  cyp = coef * (-ry * x1p / rx);
  cx = cos_p * cxp - sin_p * cyp + (x1 + x2) * 0.5;
  cy = sin_p * cxp + cos_p * cyp + (y1 + y2) * 0.5;

  ux = (x1p - cxp) / rx;
  uy = (y1p - cyp) / ry;
  vx = (-x1p - cxp) / rx;
  vy = (-y1p - cyp) / ry;

  theta1 = atan2 (uy, ux);
  dtheta = atan2 (ux * vy - uy * vx, ux * vx + uy * vy);
  if (! sweep && dtheta > 0.0)
    dtheta -= 2.0 * G_PI;
  else if (sweep && dtheta < 0.0)
    dtheta += 2.0 * G_PI;

  n_segs = MAX (1, (gint) ceil (fabs (dtheta) / (G_PI * 0.5)));
  seg_delta = dtheta / n_segs;
  for (i = 0; i < n_segs; i++)
    {
      gdouble t1 = theta1 + i * seg_delta;
      gdouble t2 = t1 + seg_delta;
      gdouble alpha = (4.0 / 3.0) * tan ((t2 - t1) * 0.25);
      gdouble ct1 = cos (t1), st1 = sin (t1);
      gdouble ct2 = cos (t2), st2 = sin (t2);
      gdouble p1x = ct1 - alpha * st1, p1y = st1 + alpha * ct1;
      gdouble p2x = ct2 + alpha * st2, p2y = st2 - alpha * ct2;
      gdouble c1x = cx + cos_p * rx * p1x - sin_p * ry * p1y;
      gdouble c1y = cy + sin_p * rx * p1x + cos_p * ry * p1y;
      gdouble c2x = cx + cos_p * rx * p2x - sin_p * ry * p2y;
      gdouble c2y = cy + sin_p * rx * p2x + cos_p * ry * p2y;
      gdouble ex  = cx + cos_p * rx * ct2 - sin_p * ry * st2;
      gdouble ey  = cy + sin_p * rx * ct2 + cos_p * ry * st2;
      cairo_curve_to (cr, c1x, c1y, c2x, c2y, ex, ey);
    }
}

static gboolean
cairo_apply_svg_path (cairo_t     *cr,
                      const gchar *d)
{
  SvgPathCursor cur;
  gchar         cmd = 0;
  gdouble       cx = 0.0, cy = 0.0, sx = 0.0, sy = 0.0;
  gdouble       last_cx = 0.0, last_cy = 0.0;
  gchar         last_cmd = 0;
  gint          ops = 0;

  if (! d || ! *d)
    return FALSE;
  cur.p = d;
  while (*cur.p && ops < 8192)
    {
      svg_skip_ws_comma (&cur);
      if (! *cur.p)
        break;
      if (g_ascii_isalpha (*cur.p))
        {
          cmd = *cur.p;
          cur.p++;
        }
      else if (cmd == 0)
        return FALSE;

      ops++;
      switch (cmd)
        {
        case 'M':
        case 'm':
          {
            gdouble x, y;
            if (! svg_read_number (&cur, &x) || ! svg_read_number (&cur, &y))
              return FALSE;
            if (cmd == 'm') { x += cx; y += cy; }
            cairo_move_to (cr, x, y);
            cx = sx = last_cx = x;
            cy = sy = last_cy = y;
            last_cmd = cmd;
            cmd = (cmd == 'm') ? 'l' : 'L';
            break;
          }
        case 'L':
        case 'l':
          {
            gdouble x, y;
            if (! svg_read_number (&cur, &x) || ! svg_read_number (&cur, &y))
              return FALSE;
            if (cmd == 'l') { x += cx; y += cy; }
            cairo_line_to (cr, x, y);
            cx = last_cx = x;
            cy = last_cy = y;
            last_cmd = cmd;
            break;
          }
        case 'H':
        case 'h':
          {
            gdouble x;
            if (! svg_read_number (&cur, &x))
              return FALSE;
            if (cmd == 'h') x += cx;
            cairo_line_to (cr, x, cy);
            cx = last_cx = x;
            last_cy = cy;
            last_cmd = cmd;
            break;
          }
        case 'V':
        case 'v':
          {
            gdouble y;
            if (! svg_read_number (&cur, &y))
              return FALSE;
            if (cmd == 'v') y += cy;
            cairo_line_to (cr, cx, y);
            cy = last_cy = y;
            last_cx = cx;
            last_cmd = cmd;
            break;
          }
        case 'C':
        case 'c':
          {
            gdouble x1, y1, x2, y2, x, y;
            if (! svg_read_number (&cur, &x1) || ! svg_read_number (&cur, &y1) ||
                ! svg_read_number (&cur, &x2) || ! svg_read_number (&cur, &y2) ||
                ! svg_read_number (&cur, &x)  || ! svg_read_number (&cur, &y))
              return FALSE;
            if (cmd == 'c')
              {
                x1 += cx; y1 += cy;
                x2 += cx; y2 += cy;
                x  += cx; y  += cy;
              }
            cairo_curve_to (cr, x1, y1, x2, y2, x, y);
            last_cx = x2; last_cy = y2;
            cx = x; cy = y;
            last_cmd = cmd;
            break;
          }
        case 'S':
        case 's':
          {
            gdouble x1, y1, x2, y2, x, y;
            if (! svg_read_number (&cur, &x2) || ! svg_read_number (&cur, &y2) ||
                ! svg_read_number (&cur, &x)  || ! svg_read_number (&cur, &y))
              return FALSE;
            if (last_cmd == 'C' || last_cmd == 'c' || last_cmd == 'S' || last_cmd == 's')
              {
                x1 = 2.0 * cx - last_cx;
                y1 = 2.0 * cy - last_cy;
              }
            else
              {
                x1 = cx;
                y1 = cy;
              }
            if (cmd == 's')
              {
                x2 += cx; y2 += cy;
                x  += cx; y  += cy;
              }
            cairo_curve_to (cr, x1, y1, x2, y2, x, y);
            last_cx = x2; last_cy = y2;
            cx = x; cy = y;
            last_cmd = cmd;
            break;
          }
        case 'Q':
        case 'q':
          {
            gdouble qx, qy, x, y, c1x, c1y, c2x, c2y;
            if (! svg_read_number (&cur, &qx) || ! svg_read_number (&cur, &qy) ||
                ! svg_read_number (&cur, &x)  || ! svg_read_number (&cur, &y))
              return FALSE;
            if (cmd == 'q')
              {
                qx += cx; qy += cy;
                x  += cx; y  += cy;
              }
            c1x = cx + (2.0 / 3.0) * (qx - cx);
            c1y = cy + (2.0 / 3.0) * (qy - cy);
            c2x = x  + (2.0 / 3.0) * (qx - x);
            c2y = y  + (2.0 / 3.0) * (qy - y);
            cairo_curve_to (cr, c1x, c1y, c2x, c2y, x, y);
            last_cx = qx; last_cy = qy;
            cx = x; cy = y;
            last_cmd = cmd;
            break;
          }
        case 'T':
        case 't':
          {
            gdouble qx, qy, x, y, c1x, c1y, c2x, c2y;
            if (! svg_read_number (&cur, &x) || ! svg_read_number (&cur, &y))
              return FALSE;
            if (last_cmd == 'Q' || last_cmd == 'q' || last_cmd == 'T' || last_cmd == 't')
              {
                qx = 2.0 * cx - last_cx;
                qy = 2.0 * cy - last_cy;
              }
            else
              {
                qx = cx;
                qy = cy;
              }
            if (cmd == 't') { x += cx; y += cy; }
            c1x = cx + (2.0 / 3.0) * (qx - cx);
            c1y = cy + (2.0 / 3.0) * (qy - cy);
            c2x = x  + (2.0 / 3.0) * (qx - x);
            c2y = y  + (2.0 / 3.0) * (qy - y);
            cairo_curve_to (cr, c1x, c1y, c2x, c2y, x, y);
            last_cx = qx; last_cy = qy;
            cx = x; cy = y;
            last_cmd = cmd;
            break;
          }
        case 'A':
        case 'a':
          {
            gdouble rx, ry, xrot, x, y;
            gint    la, sw;
            if (! svg_read_number (&cur, &rx) || ! svg_read_number (&cur, &ry) ||
                ! svg_read_number (&cur, &xrot) || ! svg_read_flag (&cur, &la) ||
                ! svg_read_flag (&cur, &sw) || ! svg_read_number (&cur, &x) ||
                ! svg_read_number (&cur, &y))
              return FALSE;
            if (cmd == 'a') { x += cx; y += cy; }
            cairo_svg_arc_to (cr, cx, cy, rx, ry, xrot, la, sw, x, y);
            cx = last_cx = x;
            cy = last_cy = y;
            last_cmd = cmd;
            break;
          }
        case 'Z':
        case 'z':
          cairo_close_path (cr);
          cx = last_cx = sx;
          cy = last_cy = sy;
          last_cmd = cmd;
          cmd = 0;
          break;
        default:
          return FALSE;
        }
      if (cmd && ! svg_next_is_number (&cur))
        cmd = 0;
    }
  return ops > 0;
}

typedef struct
{
  gdouble x;
  gdouble y;
} ShapePoint;

typedef struct
{
  const gchar *kind;
  gdouble      x, y, w, h;
  gdouble      x1, y1, x2, y2;
  gdouble      corner_radius;
  gboolean     fill_enabled;
  const gchar *fill_hex;
  gdouble      fill_opacity;
  gboolean     stroke_enabled;
  const gchar *stroke_hex;
  gdouble      stroke_width;
  gdouble      stroke_opacity;
  gdouble      rotation;
  gboolean     has_pivot;
  gdouble      pivot_x, pivot_y;
  const gchar *line_cap;
  const gchar *line_join;
  gdouble      miter_limit;
  gdouble      dashes[32];
  gint         n_dashes;
  gdouble      dash_offset;
  const gchar *fill_rule;
  gboolean     closed;
  const gchar *svg_path;
  gdouble      svg_dx, svg_dy;
  ShapePoint  *points;
  gint         n_points;
  JsonObject  *fill_gradient; /* borrowed */
  JsonObject  *fill_pattern;  /* borrowed */
} ShapeSpec;

static gboolean
parse_shape_points (JsonObject  *obj,
                    ShapePoint **out_pts,
                    gint        *out_n)
{
  JsonNode  *node = json_object_get_member (obj, "points");
  JsonArray *arr;
  guint      len, i;
  ShapePoint *pts;

  *out_pts = NULL;
  *out_n = 0;
  if (! node || ! JSON_NODE_HOLDS_ARRAY (node))
    return FALSE;
  arr = json_node_get_array (node);
  len = json_array_get_length (arr);
  if (len < 2 || len > 4096)
    return FALSE;
  pts = g_new0 (ShapePoint, len);
  for (i = 0; i < len; i++)
    {
      JsonNode *el = json_array_get_element (arr, i);
      if (JSON_NODE_HOLDS_ARRAY (el))
        {
          JsonArray *pair = json_node_get_array (el);
          if (json_array_get_length (pair) < 2)
            {
              g_free (pts);
              return FALSE;
            }
          pts[i].x = json_array_get_double_element (pair, 0);
          pts[i].y = json_array_get_double_element (pair, 1);
        }
      else if (JSON_NODE_HOLDS_OBJECT (el))
        {
          JsonObject *po = json_node_get_object (el);
          if (! get_number (po, "x", &pts[i].x) || ! get_number (po, "y", &pts[i].y))
            {
              g_free (pts);
              return FALSE;
            }
        }
      else
        {
          g_free (pts);
          return FALSE;
        }
      if (! isfinite (pts[i].x) || ! isfinite (pts[i].y))
        {
          g_free (pts);
          return FALSE;
        }
    }
  *out_pts = pts;
  *out_n = (gint) len;
  return TRUE;
}

static gboolean
parse_shape_dashes (JsonObject *obj,
                    gdouble    *out_dashes,
                    gint       *out_n)
{
  JsonNode  *node = json_object_get_member (obj, "dashArray");
  JsonArray *arr;
  guint      len, i;
  gboolean   has_length = FALSE;

  *out_n = 0;
  if (! node || JSON_NODE_HOLDS_NULL (node))
    return TRUE;
  if (! JSON_NODE_HOLDS_ARRAY (node))
    return FALSE;
  arr = json_node_get_array (node);
  len = json_array_get_length (arr);
  if (len > 32)
    return FALSE;
  for (i = 0; i < len; i++)
    {
      JsonNode *el = json_array_get_element (arr, i);
      GType     t = json_node_get_value_type (el);
      gdouble   v;
      if (t != G_TYPE_DOUBLE && t != G_TYPE_INT64)
        return FALSE;
      v = (t == G_TYPE_DOUBLE) ? json_node_get_double (el) : (gdouble) json_node_get_int (el);
      if (! isfinite (v) || v < 0.0 || v > 2000.0)
        return FALSE;
      has_length |= v > 0.0;
      out_dashes[i] = v;
    }
  /* An all-zero pattern puts Cairo into CAIRO_STATUS_INVALID_DASH. */
  if (len && ! has_length)
    return FALSE;
  *out_n = (gint) len;
  return TRUE;
}

static void
cairo_build_shape_geometry (cairo_t         *cr,
                            const ShapeSpec *s)
{
  if (str_eq (s->kind, "rect") || str_eq (s->kind, "rounded-rect"))
    {
      cairo_rounded_rect (cr, s->x, s->y, s->w, s->h,
                          str_eq (s->kind, "rounded-rect") ? s->corner_radius : 0.0);
    }
  else if (str_eq (s->kind, "ellipse"))
    {
      cairo_save (cr);
      cairo_translate (cr, s->x + s->w * 0.5, s->y + s->h * 0.5);
      cairo_scale (cr, MAX (0.5, s->w * 0.5), MAX (0.5, s->h * 0.5));
      cairo_arc (cr, 0.0, 0.0, 1.0, 0.0, 2.0 * G_PI);
      cairo_restore (cr);
    }
  else if (str_eq (s->kind, "polygon") || str_eq (s->kind, "polyline"))
    {
      gint i;
      if (s->n_points >= 2)
        {
          cairo_move_to (cr, s->points[0].x, s->points[0].y);
          for (i = 1; i < s->n_points; i++)
            cairo_line_to (cr, s->points[i].x, s->points[i].y);
          if (s->closed)
            cairo_close_path (cr);
        }
    }
  else if (str_eq (s->kind, "path"))
    {
      if (s->svg_path)
        {
          cairo_save (cr);
          cairo_translate (cr, s->svg_dx, s->svg_dy);
          cairo_apply_svg_path (cr, s->svg_path);
          cairo_restore (cr);
        }
    }
  else
    {
      gdouble angle = atan2 (s->y2 - s->y1, s->x2 - s->x1);
      gdouble head_len = MAX (14.0, s->stroke_width * 3.4);
      gdouble line_end_x = str_eq (s->kind, "arrow") ? s->x2 - cos (angle) * (head_len * 0.65) : s->x2;
      gdouble line_end_y = str_eq (s->kind, "arrow") ? s->y2 - sin (angle) * (head_len * 0.65) : s->y2;
      cairo_move_to (cr, s->x1, s->y1);
      cairo_line_to (cr, line_end_x, line_end_y);
    }
}

static void
apply_shape_stroke_style (cairo_t         *cr,
                          const ShapeSpec *s)
{
  cairo_line_cap_t  cap = CAIRO_LINE_CAP_ROUND;
  cairo_line_join_t join = CAIRO_LINE_JOIN_ROUND;

  if (s->line_cap)
    {
      if (str_eq (s->line_cap, "butt")) cap = CAIRO_LINE_CAP_BUTT;
      else if (str_eq (s->line_cap, "square")) cap = CAIRO_LINE_CAP_SQUARE;
      else cap = CAIRO_LINE_CAP_ROUND;
    }
  if (s->line_join)
    {
      if (str_eq (s->line_join, "miter")) join = CAIRO_LINE_JOIN_MITER;
      else if (str_eq (s->line_join, "bevel")) join = CAIRO_LINE_JOIN_BEVEL;
      else join = CAIRO_LINE_JOIN_ROUND;
    }
  cairo_set_line_width (cr, s->stroke_width);
  cairo_set_line_cap (cr, cap);
  cairo_set_line_join (cr, join);
  cairo_set_miter_limit (cr, CLAMP (s->miter_limit, 1.0, 100.0));
  if (s->n_dashes > 0)
    cairo_set_dash (cr, s->dashes, s->n_dashes, s->dash_offset);
  else
    cairo_set_dash (cr, NULL, 0, 0.0);
}

static gboolean
apply_shape_fill_source (cairo_t         *cr,
                         const ShapeSpec *s,
                         gdouble          u_min_x,
                         gdouble          u_min_y,
                         gdouble          u_max_x,
                         gdouble          u_max_y)
{
  gdouble uw = MAX (1.0, u_max_x - u_min_x);
  gdouble uh = MAX (1.0, u_max_y - u_min_y);

  if (s->fill_gradient)
    {
      const gchar     *gtype = optional_string (s->fill_gradient, "type", "linear");
      const gchar     *units = optional_string (s->fill_gradient, "units", "objectBoundingBox");
      gboolean         bbox = ! str_eq (units, "userSpaceOnUse");
      cairo_pattern_t *pat = NULL;
      JsonNode        *stops_node = json_object_get_member (s->fill_gradient, "stops");

      if (str_eq (gtype, "radial"))
        {
          gdouble cx = bbox ? 0.5 : (u_min_x + uw * 0.5);
          gdouble cy = bbox ? 0.5 : (u_min_y + uh * 0.5);
          gdouble r  = bbox ? 0.5 : (MAX (uw, uh) * 0.5);
          gdouble fx, fy;
          get_number (s->fill_gradient, "cx", &cx);
          get_number (s->fill_gradient, "cy", &cy);
          get_number (s->fill_gradient, "r",  &r);
          fx = cx; fy = cy;
          get_number (s->fill_gradient, "fx", &fx);
          get_number (s->fill_gradient, "fy", &fy);
          if (bbox)
            {
              gdouble pcx = u_min_x + cx * uw, pcy = u_min_y + cy * uh;
              gdouble pfx = u_min_x + fx * uw, pfy = u_min_y + fy * uh;
              gdouble pr  = r * MAX (uw, uh);
              pat = cairo_pattern_create_radial (pfx, pfy, 0.0, pcx, pcy, MAX (1.0, pr));
            }
          else
            pat = cairo_pattern_create_radial (fx, fy, 0.0, cx, cy, MAX (1.0, r));
        }
      else
        {
          gdouble gx1 = 0.0, gy1 = 0.0, gx2 = 1.0, gy2 = 0.0;
          if (json_object_has_member (s->fill_gradient, "angle") &&
              ! json_object_has_member (s->fill_gradient, "x1"))
            {
              gdouble ang = 90.0;
              gdouble rad, dx, dy;
              get_number (s->fill_gradient, "angle", &ang);
              rad = (ang - 90.0) * G_PI / 180.0;
              dx = cos (rad) * 0.5;
              dy = sin (rad) * 0.5;
              gx1 = 0.5 - dx; gy1 = 0.5 - dy;
              gx2 = 0.5 + dx; gy2 = 0.5 + dy;
              bbox = TRUE;
            }
          else
            {
              if (! bbox)
                {
                  gx1 = u_min_x; gy1 = u_min_y;
                  gx2 = u_max_x; gy2 = u_min_y;
                }
              get_number (s->fill_gradient, "x1", &gx1);
              get_number (s->fill_gradient, "y1", &gy1);
              get_number (s->fill_gradient, "x2", &gx2);
              get_number (s->fill_gradient, "y2", &gy2);
            }
          if (bbox)
            pat = cairo_pattern_create_linear (u_min_x + gx1 * uw, u_min_y + gy1 * uh,
                                               u_min_x + gx2 * uw, u_min_y + gy2 * uh);
          else
            pat = cairo_pattern_create_linear (gx1, gy1, gx2, gy2);
        }

      if (pat && stops_node && JSON_NODE_HOLDS_ARRAY (stops_node))
        {
          JsonArray *arr = json_node_get_array (stops_node);
          guint      len = json_array_get_length (arr);
          guint      i;
          for (i = 0; i < len && i < 64; i++)
            {
              JsonNode *sn = json_array_get_element (arr, i);
              if (JSON_NODE_HOLDS_OBJECT (sn))
                {
                  JsonObject  *so = json_node_get_object (sn);
                  gdouble      off = (len > 1) ? ((gdouble) i / (len - 1)) : 0.0;
                  gdouble      sop = 1.0, rr = 1.0, gg = 1.0, bb = 1.0;
                  const gchar *col = optional_string (so, "color", "#ffffff");
                  get_number (so, "offset", &off);
                  get_number (so, "opacity", &sop);
                  parse_hex_rgb (col, &rr, &gg, &bb);
                  cairo_pattern_add_color_stop_rgba (pat, CLAMP (off, 0.0, 1.0),
                                                     rr, gg, bb,
                                                     CLAMP (sop * s->fill_opacity, 0.0, 1.0));
                }
            }
        }
      if (pat)
        {
          cairo_set_source (cr, pat);
          cairo_fill_preserve (cr);
          cairo_pattern_destroy (pat);
          return TRUE;
        }
    }

  if (s->fill_pattern)
    {
      const gchar     *pkind = optional_string (s->fill_pattern, "kind", "hatch");
      const gchar     *pcol  = optional_string (s->fill_pattern, "color", s->fill_hex);
      const gchar     *bgcol = optional_string (s->fill_pattern, "backgroundHex", NULL);
      gdouble          spacing = 10.0, lw = 1.5, angle = 45.0, pop = 1.0;
      gdouble          pr, pg, pb;
      gint             tile_sz;
      cairo_surface_t *tile;
      cairo_t         *tcr;
      cairo_pattern_t *pat;
      cairo_matrix_t   mat;

      get_number (s->fill_pattern, "spacing", &spacing);
      get_number (s->fill_pattern, "lineWidth", &lw);
      get_number (s->fill_pattern, "angle", &angle);
      get_number (s->fill_pattern, "opacity", &pop);
      spacing = CLAMP (spacing, 3.0, 200.0);
      lw = CLAMP (lw, 0.5, 32.0);
      tile_sz = MAX (4, (gint) llround (spacing));

      if (bgcol && valid_hex (bgcol))
        {
          gdouble br, bg, bb;
          parse_hex_rgb (bgcol, &br, &bg, &bb);
          cairo_set_source_rgba (cr, br, bg, bb, CLAMP (s->fill_opacity, 0.0, 1.0));
          cairo_fill_preserve (cr);
        }

      tile = cairo_image_surface_create (CAIRO_FORMAT_ARGB32, tile_sz, tile_sz);
      tcr = cairo_create (tile);
      parse_hex_rgb (pcol, &pr, &pg, &pb);
      cairo_set_source_rgba (tcr, pr, pg, pb, CLAMP (pop * s->fill_opacity, 0.0, 1.0));
      cairo_set_line_width (tcr, lw);
      if (str_eq (pkind, "dots"))
        {
          cairo_arc (tcr, tile_sz * 0.5, tile_sz * 0.5, MAX (0.8, lw), 0.0, 2.0 * G_PI);
          cairo_fill (tcr);
        }
      else if (str_eq (pkind, "grid") || str_eq (pkind, "crosshatch"))
        {
          cairo_move_to (tcr, 0.0, tile_sz * 0.5);
          cairo_line_to (tcr, tile_sz, tile_sz * 0.5);
          cairo_move_to (tcr, tile_sz * 0.5, 0.0);
          cairo_line_to (tcr, tile_sz * 0.5, tile_sz);
          cairo_stroke (tcr);
        }
      else
        {
          cairo_move_to (tcr, 0.0, tile_sz * 0.5);
          cairo_line_to (tcr, tile_sz, tile_sz * 0.5);
          cairo_stroke (tcr);
        }
      cairo_destroy (tcr);
      pat = cairo_pattern_create_for_surface (tile);
      cairo_pattern_set_extend (pat, CAIRO_EXTEND_REPEAT);
      cairo_matrix_init_rotate (&mat, -angle * G_PI / 180.0);
      cairo_pattern_set_matrix (pat, &mat);
      cairo_set_source (cr, pat);
      cairo_fill_preserve (cr);
      cairo_pattern_destroy (pat);
      cairo_surface_destroy (tile);
      return TRUE;
    }

  {
    gdouble fr, fg, fb;
    parse_hex_rgb (s->fill_hex, &fr, &fg, &fb);
    cairo_set_source_rgba (cr, fr, fg, fb, CLAMP (s->fill_opacity, 0.0, 1.0));
    cairo_fill_preserve (cr);
    return TRUE;
  }
}

static cairo_surface_t *
render_shape_spec_cairo (const ShapeSpec *s,
                         gint            *out_ox,
                         gint            *out_oy,
                         gint            *out_bw,
                         gint            *out_bh)
{
  gboolean         is_line_or_arrow = str_eq (s->kind, "line") || str_eq (s->kind, "arrow");
  cairo_surface_t *probe;
  cairo_t         *pcr;
  gdouble          u_min_x = 0.0, u_min_y = 0.0, u_max_x = 0.0, u_max_y = 0.0;
  gdouble          piv_x, piv_y, rot_rad;
  gdouble          min_x = G_MAXDOUBLE, min_y = G_MAXDOUBLE;
  gdouble          max_x = -G_MAXDOUBLE, max_y = -G_MAXDOUBLE;
  gdouble          pad;
  gint             ox, oy, bw, bh;
  cairo_surface_t *surface;
  cairo_t         *cr;
  gdouble          sr, sg, sb;

  /* 1. Measure exact unrotated + rotated path bounds via flattened Cairo path */
  probe = cairo_image_surface_create (CAIRO_FORMAT_ARGB32, 1, 1);
  pcr = cairo_create (probe);
  cairo_build_shape_geometry (pcr, s);
  cairo_path_extents (pcr, &u_min_x, &u_min_y, &u_max_x, &u_max_y);
  if (u_max_x <= u_min_x && u_max_y <= u_min_y)
    {
      u_min_x = s->x; u_min_y = s->y;
      u_max_x = s->x + MAX (2.0, s->w);
      u_max_y = s->y + MAX (2.0, s->h);
    }

  piv_x = s->has_pivot ? s->pivot_x : (u_min_x + u_max_x) * 0.5;
  piv_y = s->has_pivot ? s->pivot_y : (u_min_y + u_max_y) * 0.5;
  rot_rad = s->rotation * G_PI / 180.0;

  if (fabs (s->rotation) < 1e-4)
    {
      min_x = u_min_x; min_y = u_min_y;
      max_x = u_max_x; max_y = u_max_y;
    }
  else
    {
      cairo_path_t *flat = cairo_copy_path_flat (pcr);
      gdouble       cr_cos = cos (rot_rad), cr_sin = sin (rot_rad);
      gint          i;

      /* Keep exact quarter turns on the pixel grid. A tiny residual
       * cosine can move floor(min_y) by one after a translation. */
      if (fmod (s->rotation, 90.0) == 0.0)
        {
          cr_cos = round (cr_cos);
          cr_sin = round (cr_sin);
        }
      for (i = 0; i < flat->num_data; i += flat->data[i].header.length)
        {
          cairo_path_data_t *d = &flat->data[i];
          if (d->header.type == CAIRO_PATH_MOVE_TO || d->header.type == CAIRO_PATH_LINE_TO)
            {
              gdouble dx = d[1].point.x - piv_x;
              gdouble dy = d[1].point.y - piv_y;
              gdouble rx = piv_x + dx * cr_cos - dy * cr_sin;
              gdouble ry = piv_y + dx * cr_sin + dy * cr_cos;
              if (rx < min_x) min_x = rx;
              if (ry < min_y) min_y = ry;
              if (rx > max_x) max_x = rx;
              if (ry > max_y) max_y = ry;
            }
        }
      cairo_path_destroy (flat);
      if (min_x > max_x)
        {
          min_x = u_min_x; min_y = u_min_y;
          max_x = u_max_x; max_y = u_max_y;
        }
    }
  cairo_destroy (pcr);
  cairo_surface_destroy (probe);

  if (str_eq (s->kind, "arrow"))
    {
      gdouble head_len = MAX (18.0, s->stroke_width * 4.5);
      pad = ceil (s->stroke_width * 2.5 + head_len);
    }
  else if (is_line_or_arrow || s->stroke_enabled)
    pad = ceil (s->stroke_width * 2.0 + 4.0);
  else
    pad = 3.0;

  ox = (gint) floor (min_x - pad);
  oy = (gint) floor (min_y - pad);
  bw = MAX (4, (gint) ceil (max_x - min_x + pad * 2.0));
  bh = MAX (4, (gint) ceil (max_y - min_y + pad * 2.0));
  if (bw > GIMP_MAX_IMAGE_SIZE || bh > GIMP_MAX_IMAGE_SIZE)
    return NULL;

  surface = cairo_image_surface_create (CAIRO_FORMAT_ARGB32, bw, bh);
  if (cairo_surface_status (surface) != CAIRO_STATUS_SUCCESS)
    {
      cairo_surface_destroy (surface);
      return NULL;
    }
  cr = cairo_create (surface);
  cairo_set_antialias (cr, CAIRO_ANTIALIAS_BEST);
  cairo_translate (cr, -ox, -oy);
  if (fabs (s->rotation) >= 1e-4)
    {
      cairo_translate (cr, piv_x, piv_y);
      if (fmod (s->rotation, 90.0) == 0.0)
        {
          /* Match the exact matrix used to measure the path above. */
          gdouble c = round (cos (rot_rad)), sn = round (sin (rot_rad));
          cairo_matrix_t turn = { c, sn, -sn, c, 0, 0 };
          cairo_transform (cr, &turn);
        }
      else
        cairo_rotate (cr, rot_rad);
      cairo_translate (cr, -piv_x, -piv_y);
    }

  if (s->fill_rule && str_eq (s->fill_rule, "evenodd"))
    cairo_set_fill_rule (cr, CAIRO_FILL_RULE_EVEN_ODD);
  else
    cairo_set_fill_rule (cr, CAIRO_FILL_RULE_WINDING);

  parse_hex_rgb (s->stroke_hex, &sr, &sg, &sb);

  if (is_line_or_arrow)
    {
      gdouble angle = atan2 (s->y2 - s->y1, s->x2 - s->x1);
      gdouble head_len = MAX (14.0, s->stroke_width * 3.4);
      gdouble fr, fg, fb;
      gdouble col_r, col_g, col_b, col_a;

      parse_hex_rgb (s->fill_hex, &fr, &fg, &fb);
      col_r = s->stroke_enabled ? sr : fr;
      col_g = s->stroke_enabled ? sg : fg;
      col_b = s->stroke_enabled ? sb : fb;
      col_a = s->stroke_enabled ? s->stroke_opacity : s->fill_opacity;

      cairo_build_shape_geometry (cr, s);
      cairo_set_source_rgba (cr, col_r, col_g, col_b, CLAMP (col_a, 0.0, 1.0));
      apply_shape_stroke_style (cr, s);
      cairo_stroke (cr);

      if (str_eq (s->kind, "arrow"))
        {
          gdouble wing = 0.44;
          cairo_set_dash (cr, NULL, 0, 0.0);
          cairo_move_to (cr, s->x2, s->y2);
          cairo_line_to (cr, s->x2 - head_len * cos (angle - wing), s->y2 - head_len * sin (angle - wing));
          cairo_line_to (cr, s->x2 - head_len * cos (angle + wing), s->y2 - head_len * sin (angle + wing));
          cairo_close_path (cr);
          cairo_fill (cr);
        }
    }
  else
    {
      cairo_build_shape_geometry (cr, s);
      if (s->fill_enabled)
        apply_shape_fill_source (cr, s, u_min_x, u_min_y, u_max_x, u_max_y);
      if (s->stroke_enabled)
        {
          cairo_set_source_rgba (cr, sr, sg, sb, CLAMP (s->stroke_opacity, 0.0, 1.0));
          apply_shape_stroke_style (cr, s);
          cairo_stroke (cr);
        }
      else
        cairo_new_path (cr);
    }

  cairo_surface_flush (surface);
  cairo_destroy (cr);
  *out_ox = ox;
  *out_oy = oy;
  *out_bw = bw;
  *out_bh = bh;
  return surface;
}

/* The shape or fill description is stored in its original layer coordinates.
 * This affine map takes those coordinates to the current layer buffer.
 * Composing it with edits lets a style change redraw paths, arrowheads,
 * patterns and gradients in the same place after raster transforms. */
void
read_source_placement (JsonObject *shape, GimpMatrix3 *m, GimpInterpolationType *interp)
{
  JsonNode *node = json_object_get_member (shape, "placement");
  JsonObject *obj;
  GimpMatrix3 matrix = { { { 1, 0, 0 }, { 0, 1, 0 }, { 0, 0, 1 } } };
  gint64 sampling;

  gimp_matrix3_identity (m);
  *interp = GIMP_INTERPOLATION_NONE;
  if (! node || ! JSON_NODE_HOLDS_OBJECT (node)) return;
  obj = json_node_get_object (node);
  if (! get_number (obj, "xx", &matrix.coeff[0][0]) ||
      ! get_number (obj, "xy", &matrix.coeff[0][1]) ||
      ! get_number (obj, "tx", &matrix.coeff[0][2]) ||
      ! get_number (obj, "yx", &matrix.coeff[1][0]) ||
      ! get_number (obj, "yy", &matrix.coeff[1][1]) ||
      ! get_number (obj, "ty", &matrix.coeff[1][2]) ||
      ! get_int (obj, "sampling", &sampling) ||
      sampling < GIMP_INTERPOLATION_NONE || sampling > GIMP_INTERPOLATION_LOHALO)
    return;
  for (gint i = 0; i < 2; i++)
    for (gint j = 0; j < 3; j++)
      if (! isfinite (matrix.coeff[i][j]) || fabs (matrix.coeff[i][j]) > GIMP_MAX_IMAGE_SIZE * 4)
        return;
  if (fabs (gimp_matrix3_determinant (&matrix)) < 1e-12) return;
  *m = matrix;
  *interp = sampling;
}

static void
write_source_placement (JsonObject *shape, const GimpMatrix3 *m, GimpInterpolationType interp)
{
  JsonObject *obj;
  if (gimp_matrix3_is_identity (m))
    {
      json_object_remove_member (shape, "placement");
      return;
    }
  obj = json_object_new ();
  json_object_set_double_member (obj, "xx", m->coeff[0][0]);
  json_object_set_double_member (obj, "xy", m->coeff[0][1]);
  json_object_set_double_member (obj, "tx", m->coeff[0][2]);
  json_object_set_double_member (obj, "yx", m->coeff[1][0]);
  json_object_set_double_member (obj, "yy", m->coeff[1][1]);
  json_object_set_double_member (obj, "ty", m->coeff[1][2]);
  json_object_set_int_member (obj, "sampling", interp);
  json_object_set_object_member (shape, "placement", obj);
}

void
transform_source_placement (GimpItem *item, const GimpMatrix3 *change,
                           const GimpInterpolationType *resample)
{
  const gchar *key = gimp_item_parasite_find (item, NC_FILL_META) ? NC_FILL_META : SHAPE_PARASITE_NAME;
  g_autoptr (JsonObject) source = snapshot_parasite_json (item, key);
  GimpMatrix3 placement;
  GimpInterpolationType interp;

  if (! source || ! gimp_item_is_attached (item) || gimp_matrix3_is_identity (change))
    return;
  read_source_placement (source, &placement, &interp);
  gimp_matrix3_mult (change, &placement);
  write_source_placement (source, &placement, resample ? *resample : interp);
  attach_parasite_json (item, key, source, TRUE);
}

static JsonObject *
shape_metadata (const ShapeSpec *s, gint ox, gint oy)
{
  JsonObject *obj = json_object_new ();

  json_object_set_string_member (obj, "kind", s->kind);
  json_object_set_double_member (obj, "x", s->x - ox);
  json_object_set_double_member (obj, "y", s->y - oy);
  json_object_set_double_member (obj, "width", s->w);
  json_object_set_double_member (obj, "height", s->h);
  json_object_set_double_member (obj, "x1", s->x1 - ox);
  json_object_set_double_member (obj, "y1", s->y1 - oy);
  json_object_set_double_member (obj, "x2", s->x2 - ox);
  json_object_set_double_member (obj, "y2", s->y2 - oy);
  json_object_set_double_member (obj, "cornerRadius", s->corner_radius);
  json_object_set_boolean_member (obj, "fillEnabled", s->fill_enabled);
  json_object_set_string_member (obj, "fillHex", s->fill_hex);
  json_object_set_double_member (obj, "fillOpacity", s->fill_opacity);
  json_object_set_boolean_member (obj, "strokeEnabled", s->stroke_enabled);
  json_object_set_string_member (obj, "strokeHex", s->stroke_hex);
  json_object_set_double_member (obj, "strokeWidth", s->stroke_width);
  json_object_set_double_member (obj, "strokeOpacity", s->stroke_opacity);
  json_object_set_double_member (obj, "rotation", s->rotation);
  if (s->has_pivot)
    {
      json_object_set_double_member (obj, "pivotX", s->pivot_x - ox);
      json_object_set_double_member (obj, "pivotY", s->pivot_y - oy);
    }
  if (s->line_cap)
    json_object_set_string_member (obj, "lineCap", s->line_cap);
  if (s->line_join)
    json_object_set_string_member (obj, "lineJoin", s->line_join);
  json_object_set_double_member (obj, "miterLimit", s->miter_limit);
  json_object_set_double_member (obj, "dashOffset", s->dash_offset);
  if (s->n_dashes > 0)
    {
      JsonArray *da = json_array_new ();
      gint       i;
      for (i = 0; i < s->n_dashes; i++)
        json_array_add_double_element (da, s->dashes[i]);
      json_object_set_array_member (obj, "dashArray", da);
    }
  if (s->fill_rule)
    json_object_set_string_member (obj, "fillRule", s->fill_rule);
  json_object_set_boolean_member (obj, "closed", s->closed);
  if (s->svg_path)
    {
      json_object_set_string_member (obj, "svgPath", s->svg_path);
      json_object_set_double_member (obj, "originOffsetX", ox - s->svg_dx);
      json_object_set_double_member (obj, "originOffsetY", oy - s->svg_dy);
    }
  if (s->points && s->n_points > 0)
    {
      JsonArray *pa = json_array_new ();
      gint       i;
      for (i = 0; i < s->n_points; i++)
        {
          JsonArray *pair = json_array_new ();
          json_array_add_double_element (pair, s->points[i].x - ox);
          json_array_add_double_element (pair, s->points[i].y - oy);
          json_array_add_array_element (pa, pair);
        }
      json_object_set_array_member (obj, "points", pa);
    }
  if (s->fill_gradient)
    {
      JsonNode *gn = json_node_new (JSON_NODE_OBJECT);
      json_node_set_object (gn, s->fill_gradient);
      json_object_set_member (obj, "fillGradient", json_node_copy (gn));
      json_node_unref (gn);
    }
  if (s->fill_pattern)
    {
      JsonNode *pn = json_node_new (JSON_NODE_OBJECT);
      json_node_set_object (pn, s->fill_pattern);
      json_object_set_member (obj, "fillPattern", json_node_copy (pn));
      json_node_unref (pn);
    }

  return obj;
}

static gboolean
parse_shape_style (Request   *r,
                   ShapeSpec *spec)
{
  JsonObject  *args = r->args;
  const gchar *kind = spec->kind;

  if (! kind || (! str_eq (kind, "rect") &&
                 ! str_eq (kind, "rounded-rect") &&
                 ! str_eq (kind, "ellipse") &&
                 ! str_eq (kind, "line") &&
                 ! str_eq (kind, "arrow") &&
                 ! str_eq (kind, "polygon") &&
                 ! str_eq (kind, "polyline") &&
                 ! str_eq (kind, "path")))
    return invalid (r, "kind");

  if (! valid_hex (spec->fill_hex))
    return invalid (r, "fillHex");
  if (! valid_hex (spec->stroke_hex))
    return invalid (r, "strokeHex");
  if (json_object_has_member (args, "fillEnabled") && ! get_bool (args, "fillEnabled", &spec->fill_enabled))
    return invalid (r, "fillEnabled");
  if (json_object_has_member (args, "strokeEnabled") && ! get_bool (args, "strokeEnabled", &spec->stroke_enabled))
    return invalid (r, "strokeEnabled");
  if (json_object_has_member (args, "fillOpacity") &&
      (! get_number (args, "fillOpacity", &spec->fill_opacity) || spec->fill_opacity < 0.0 || spec->fill_opacity > 1.0))
    return invalid (r, "fillOpacity");
  if (json_object_has_member (args, "strokeOpacity") &&
      (! get_number (args, "strokeOpacity", &spec->stroke_opacity) || spec->stroke_opacity < 0.0 || spec->stroke_opacity > 1.0))
    return invalid (r, "strokeOpacity");
  if (json_object_has_member (args, "strokeWidth") &&
      (! get_number (args, "strokeWidth", &spec->stroke_width) || spec->stroke_width < 0.25 || spec->stroke_width > 200.0))
    return invalid (r, "strokeWidth");
  if (json_object_has_member (args, "cornerRadius") &&
      (! get_number (args, "cornerRadius", &spec->corner_radius) || spec->corner_radius < 0.0 || spec->corner_radius > 2000.0))
    return invalid (r, "cornerRadius");
  if (json_object_has_member (args, "rotation") &&
      (! get_number (args, "rotation", &spec->rotation) || spec->rotation < -3600.0 || spec->rotation > 3600.0))
    return invalid (r, "rotation");
  if (json_object_has_member (args, "pivotX") || json_object_has_member (args, "pivotY"))
    {
      if (! get_number (args, "pivotX", &spec->pivot_x) || ! get_number (args, "pivotY", &spec->pivot_y))
        return invalid (r, "pivotX");
      spec->has_pivot = TRUE;
    }
  if (json_object_has_member (args, "miterLimit") &&
      (! get_number (args, "miterLimit", &spec->miter_limit) || spec->miter_limit < 1.0 || spec->miter_limit > 100.0))
    return invalid (r, "miterLimit");
  if (json_object_has_member (args, "dashOffset") && ! get_number (args, "dashOffset", &spec->dash_offset))
    return invalid (r, "dashOffset");
  if (json_object_has_member (args, "dashArray") &&
      ! parse_shape_dashes (args, spec->dashes, &spec->n_dashes))
    return invalid (r, "dashArray");
  if (json_object_has_member (args, "closed") && ! get_bool (args, "closed", &spec->closed))
    return invalid (r, "closed");
  if (! spec->line_cap || (! str_eq (spec->line_cap, "butt") && ! str_eq (spec->line_cap, "round") && ! str_eq (spec->line_cap, "square")))
    return invalid (r, "lineCap");
  if (! spec->line_join || (! str_eq (spec->line_join, "miter") && ! str_eq (spec->line_join, "round") && ! str_eq (spec->line_join, "bevel")))
    return invalid (r, "lineJoin");
  if (! spec->fill_rule || (! str_eq (spec->fill_rule, "nonzero") && ! str_eq (spec->fill_rule, "evenodd")))
    return invalid (r, "fillRule");

  if (json_object_has_member (args, "fillGradient"))
    {
      JsonNode *node = json_object_get_member (args, "fillGradient");

      if (! JSON_NODE_HOLDS_OBJECT (node) && ! JSON_NODE_HOLDS_NULL (node))
        return invalid (r, "fillGradient");
      spec->fill_gradient = JSON_NODE_HOLDS_OBJECT (node) ? json_node_get_object (node) : NULL;
      if (spec->fill_gradient && ! json_object_has_member (args, "fillEnabled"))
        spec->fill_enabled = TRUE;
    }
  if (json_object_has_member (args, "fillPattern"))
    {
      JsonNode *node = json_object_get_member (args, "fillPattern");

      if (! JSON_NODE_HOLDS_OBJECT (node) && ! JSON_NODE_HOLDS_NULL (node))
        return invalid (r, "fillPattern");
      spec->fill_pattern = JSON_NODE_HOLDS_OBJECT (node) ? json_node_get_object (node) : NULL;
      if (spec->fill_pattern && ! json_object_has_member (args, "fillEnabled"))
        spec->fill_enabled = TRUE;
    }

  return TRUE;
}

gboolean
create_shape (Request *r)
{
  GimpImage       *image = r->doc->image;
  JsonObject      *args = r->args;
  const gchar     *kind = get_string (args, "kind");
  const gchar     *name = get_string (args, "name");
  ShapeSpec        spec;
  GimpLayer       *parent_group = NULL;
  gint             insert_pos = 0;
  gboolean         is_open;
  gint             ox, oy, bw, bh;
  cairo_surface_t *surface;
  GimpLayer       *layer;
  GeglRectangle    rect;

  memset (&spec, 0, sizeof (spec));
  if (! kind)
    return invalid (r, "kind");

  is_open = str_eq (kind, "line") || str_eq (kind, "arrow") || str_eq (kind, "polyline");
  spec.kind = kind;
  spec.fill_enabled = ! is_open;
  spec.stroke_enabled = is_open;
  spec.fill_hex = optional_string (args, "fillHex", "#5ea3ff");
  spec.stroke_hex = optional_string (args, "strokeHex", "#ffffff");
  spec.fill_opacity = 1.0;
  spec.stroke_opacity = 1.0;
  spec.stroke_width = 4.0;
  spec.miter_limit = 10.0;
  spec.closed = ! str_eq (kind, "polyline");
  spec.line_cap = optional_string (args, "lineCap", is_open ? "round" : "butt");
  spec.line_join = optional_string (args, "lineJoin", "round");
  spec.fill_rule = optional_string (args, "fillRule", "nonzero");

  if (json_object_has_member (args, "name") && ! valid_name (name))
    return invalid (r, "name");
  if (str_eq (kind, "rounded-rect"))
    spec.corner_radius = 18.0;
  if (! parse_shape_style (r, &spec))
    return FALSE;
  if ((json_object_has_member (args, "parentId") || json_object_has_member (args, "position")) &&
      ! layer_destination (r, NULL, &parent_group, &insert_pos))
    return FALSE;

  if (str_eq (kind, "polygon") || str_eq (kind, "polyline"))
    {
      if (! parse_shape_points (args, &spec.points, &spec.n_points))
        return invalid (r, "points");
    }
  else if (str_eq (kind, "path"))
    {
      spec.svg_path = get_string (args, "svgPath");
      if (! spec.svg_path || ! *spec.svg_path || strlen (spec.svg_path) > 65536)
        return invalid (r, "svgPath");
    }
  else if (str_eq (kind, "line") || str_eq (kind, "arrow"))
    {
      if (! get_number (args, "x1", &spec.x1) || ! get_number (args, "y1", &spec.y1) ||
          ! get_number (args, "x2", &spec.x2) || ! get_number (args, "y2", &spec.y2))
        {
          if (! get_number (args, "x", &spec.x) || ! get_number (args, "y", &spec.y) ||
              ! get_number (args, "width", &spec.w) || ! get_number (args, "height", &spec.h))
            return invalid (r, "bounds");
          spec.x1 = spec.x;
          spec.y1 = spec.y;
          spec.x2 = spec.x + spec.w;
          spec.y2 = spec.y + spec.h;
        }
      spec.x = MIN (spec.x1, spec.x2);
      spec.y = MIN (spec.y1, spec.y2);
      spec.w = MAX (2.0, fabs (spec.x2 - spec.x1));
      spec.h = MAX (2.0, fabs (spec.y2 - spec.y1));
    }
  else
    {
      if (! get_number (args, "x", &spec.x) || ! get_number (args, "y", &spec.y) ||
          ! get_number (args, "width", &spec.w) || ! get_number (args, "height", &spec.h) ||
          spec.w < 2.0 || spec.h < 2.0 || spec.w > GIMP_MAX_IMAGE_SIZE || spec.h > GIMP_MAX_IMAGE_SIZE)
        return invalid (r, "bounds");
      spec.x1 = spec.x;
      spec.y1 = spec.y;
      spec.x2 = spec.x + spec.w;
      spec.y2 = spec.y + spec.h;
    }

  surface = render_shape_spec_cairo (&spec, &ox, &oy, &bw, &bh);
  if (! surface)
    {
      g_free (spec.points);
      return fail (r, "FAILED", "Cannot render shape surface", "bounds");
    }

  if (! name)
    {
      name = str_eq (kind, "rect") ? "Rectangle" :
             str_eq (kind, "rounded-rect") ? "Rounded Rectangle" :
             str_eq (kind, "ellipse") ? "Ellipse" :
             str_eq (kind, "polygon") ? "Polygon" :
             str_eq (kind, "polyline") ? "Polyline" :
             str_eq (kind, "path") ? "Vector Path" :
             str_eq (kind, "line") ? "Line" : "Arrow";
    }
  layer = gimp_layer_new (image, bw, bh, gimp_image_get_layer_format (image, TRUE),
                          name, 1.0, gimp_image_get_default_new_layer_mode (image));
  if (layer)
    {
      rect.x = 0; rect.y = 0; rect.width = bw; rect.height = bh;
      gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)),
                       &rect, 0, babl_format ("cairo-ARGB32"),
                       cairo_image_surface_get_data (surface),
                       cairo_image_surface_get_stride (surface));
      gimp_item_set_offset (GIMP_ITEM (layer), ox, oy);
      {
        g_autoptr (JsonObject) shape = shape_metadata (&spec, ox, oy);
        attach_parasite_json (GIMP_ITEM (layer), SHAPE_PARASITE_NAME, shape, FALSE);
      }
      if (! gimp_image_add_layer (image, layer, parent_group, insert_pos, TRUE))
        g_clear_object (&layer);
    }
  cairo_surface_destroy (surface);
  g_free (spec.points);
  if (! layer)
    return fail (r, "FAILED", "Cannot create shape layer", "kind");
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  r->doc->revision++;
  return TRUE;
}

/* Bounds in the destination plane, before the layer offset. */
static void
shape_bounds (const GimpMatrix3 *m, gdouble x, gdouble y, gdouble w, gdouble h,
              gdouble *left, gdouble *top, gdouble *right, gdouble *bottom)
{
  *left = *top = G_MAXDOUBLE;
  *right = *bottom = -G_MAXDOUBLE;
  for (gint i = 0; i < 4; i++)
    {
      gdouble u, v;
      gimp_matrix3_transform_point (m, x + ((i & 1) ? w : 0), y + ((i & 2) ? h : 0), &u, &v);
      *left = MIN (*left, u);
      *top = MIN (*top, v);
      *right = MAX (*right, u);
      *bottom = MAX (*bottom, v);
    }
}

/* Patches name document coordinates, including when only one endpoint
 * coordinate was supplied. Keep the untouched axis in display space. */
static void
patch_shape_point (JsonObject *existing, JsonObject *args,
                   const gchar *x_key, const gchar *y_key, gint ox, gint oy,
                   const GimpMatrix3 *m, const GimpMatrix3 *inverse, gdouble *x, gdouble *y)
{
  gdouble u, v;

  if (! json_object_has_member (args, x_key) && ! json_object_has_member (args, y_key)) return;
  if (! get_number (existing, x_key, &u) || ! get_number (existing, y_key, &v))
    u = v = 0;
  gimp_matrix3_transform_point (m, u, v, &u, &v);
  if (json_object_has_member (args, x_key)) u = *x - ox;
  if (json_object_has_member (args, y_key)) v = *y - oy;
  gimp_matrix3_transform_point (inverse, u, v, x, y);
  *x += ox;
  *y += oy;
}

static void
map_shape_patch (JsonObject *existing, JsonObject *args, const GimpMatrix3 *m,
                 gint ox, gint oy, ShapeSpec *s)
{
  GimpMatrix3 inverse = *m;

  if (gimp_matrix3_is_identity (m)) return;
  gimp_matrix3_invert (&inverse);
  patch_shape_point (existing, args, "x1", "y1", ox, oy, m, &inverse, &s->x1, &s->y1);
  patch_shape_point (existing, args, "x2", "y2", ox, oy, m, &inverse, &s->x2, &s->y2);
  patch_shape_point (existing, args, "pivotX", "pivotY", ox, oy, m, &inverse,
                     &s->pivot_x, &s->pivot_y);
  if (json_object_has_member (args, "points"))
    for (gint i = 0; i < s->n_points; i++)
      {
        ShapePoint *p = &s->points[i];
        gimp_matrix3_transform_point (&inverse, p->x - ox, p->y - oy, &p->x, &p->y);
        p->x += ox;
        p->y += oy;
      }

  if (json_object_has_member (args, "x") || json_object_has_member (args, "y") ||
      json_object_has_member (args, "width") || json_object_has_member (args, "height"))
    {
      gdouble x = 0, y = 0, w = 0, h = 0, left, top, right, bottom, u, v;
      gdouble sx = hypot (m->coeff[0][0], m->coeff[1][0]);
      gdouble sy = hypot (m->coeff[0][1], m->coeff[1][1]);
      gboolean swapped = fabs (m->coeff[0][0]) < 1e-10 && fabs (m->coeff[1][1]) < 1e-10;

      get_number (existing, "x", &x);
      get_number (existing, "y", &y);
      get_number (existing, "width", &w);
      get_number (existing, "height", &h);
      shape_bounds (m, x, y, w, h, &left, &top, &right, &bottom);
      if (json_object_has_member (args, "x")) left = s->x - ox;
      if (json_object_has_member (args, "y")) top = s->y - oy;
      if (json_object_has_member (args, "width"))
        {
          if (swapped) h = s->w / sy;
          else         w = s->w / sx;
        }
      if (json_object_has_member (args, "height"))
        {
          if (swapped) w = s->h / sx;
          else         h = s->h / sy;
        }
      shape_bounds (m, 0, 0, w, h, &u, &v, &right, &bottom);
      gimp_matrix3_transform_point (&inverse, left - u + m->coeff[0][2],
                                    top - v + m->coeff[1][2], &s->x, &s->y);
      s->x += ox;
      s->y += oy;
      s->w = w;
      s->h = h;
    }
}

static gboolean
shape_reframes (JsonObject *before, JsonObject *after)
{
  static const gchar *fields[] = {
    "kind", "x", "y", "width", "height", "x1", "y1", "x2", "y2", "rotation",
    "pivotX", "pivotY", "points", "svgPath", "closed", "strokeEnabled", "strokeWidth"
  };
  for (guint i = 0; i < G_N_ELEMENTS (fields); i++)
    {
      JsonNode *a = json_object_get_member (before, fields[i]);
      JsonNode *b = json_object_get_member (after, fields[i]);
      if (a != b && (! a || ! b || ! json_node_equal (a, b))) return TRUE;
    }
  return FALSE;
}

gboolean
update_shape (Request *r)
{
  GimpImage       *image = r->doc->image;
  GimpLayer       *layer = lookup_layer (r, "layerId");
  JsonObject      *existing;
  ShapeSpec        spec;
  gint             cur_ox, cur_oy, new_ox, new_oy, bw, bh, i;
  cairo_surface_t *surface;
  GeglBuffer      *new_buf;
  GeglRectangle    rect, bounds;
  GimpMatrix3      placement;
  GimpInterpolationType sampling;
  g_autoptr (JsonObject) updated = NULL;
  gboolean reframe;

  if (! layer)
    return FALSE;
  if (gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
    return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
  existing = snapshot_shape (GIMP_ITEM (layer));
  if (! existing)
    return fail (r, "INVALID_TARGET", "Layer is not an editable parametric shape", "layerId");

  read_source_placement (existing, &placement, &sampling);
  memset (&spec, 0, sizeof (spec));
  gimp_item_get_offset (GIMP_ITEM (layer), &cur_ox, &cur_oy);
  spec.kind = optional_string (r->args, "kind", optional_string (existing, "kind", "rounded-rect"));
  spec.fill_hex = optional_string (r->args, "fillHex", optional_string (existing, "fillHex", "#5ea3ff"));
  spec.stroke_hex = optional_string (r->args, "strokeHex", optional_string (existing, "strokeHex", "#ffffff"));
  spec.fill_enabled = TRUE;
  spec.stroke_enabled = FALSE;
  spec.fill_opacity = 1.0;
  spec.stroke_opacity = 1.0;
  spec.miter_limit = 10.0;
  spec.closed = TRUE;
  get_bool (existing, "fillEnabled", &spec.fill_enabled);
  get_bool (existing, "strokeEnabled", &spec.stroke_enabled);
  get_number (existing, "fillOpacity", &spec.fill_opacity);
  get_number (existing, "strokeOpacity", &spec.stroke_opacity);
  get_number (existing, "rotation", &spec.rotation);
  get_number (existing, "miterLimit", &spec.miter_limit);
  get_number (existing, "dashOffset", &spec.dash_offset);
  get_bool (existing, "closed", &spec.closed);
  spec.line_cap = optional_string (r->args, "lineCap", optional_string (existing, "lineCap", "round"));
  spec.line_join = optional_string (r->args, "lineJoin", optional_string (existing, "lineJoin", "round"));
  spec.fill_rule = optional_string (r->args, "fillRule", optional_string (existing, "fillRule", "nonzero"));
  spec.svg_path = optional_string (r->args, "svgPath", optional_string (existing, "svgPath", NULL));
  if (spec.svg_path && ! json_object_has_member (r->args, "svgPath"))
    {
      /* The SVG data keeps its original coordinates across layer moves.
       * Account for that offset in both measurement and drawing. */
      gdouble origin_x = cur_ox, origin_y = cur_oy;

      get_number (existing, "originOffsetX", &origin_x);
      get_number (existing, "originOffsetY", &origin_y);
      spec.svg_dx = cur_ox - origin_x;
      spec.svg_dy = cur_oy - origin_y;
    }
  parse_shape_dashes (existing, spec.dashes, &spec.n_dashes);

  if (json_object_has_member (existing, "fillGradient") &&
      JSON_NODE_HOLDS_OBJECT (json_object_get_member (existing, "fillGradient")))
    spec.fill_gradient = json_object_get_object_member (existing, "fillGradient");
  if (json_object_has_member (existing, "fillPattern") &&
      JSON_NODE_HOLDS_OBJECT (json_object_get_member (existing, "fillPattern")))
    spec.fill_pattern = json_object_get_object_member (existing, "fillPattern");

  spec.x = 0; spec.y = 0; spec.w = 100; spec.h = 100;
  spec.x1 = 0; spec.y1 = 0; spec.x2 = 100; spec.y2 = 100;
  spec.corner_radius = 18.0; spec.stroke_width = 4.0;
  get_number (existing, "x", &spec.x);
  get_number (existing, "y", &spec.y);
  get_number (existing, "width", &spec.w);
  get_number (existing, "height", &spec.h);
  get_number (existing, "x1", &spec.x1);
  get_number (existing, "y1", &spec.y1);
  get_number (existing, "x2", &spec.x2);
  get_number (existing, "y2", &spec.y2);
  get_number (existing, "cornerRadius", &spec.corner_radius);
  get_number (existing, "strokeWidth", &spec.stroke_width);
  if (json_object_has_member (existing, "pivotX") && json_object_has_member (existing, "pivotY"))
    {
      get_number (existing, "pivotX", &spec.pivot_x);
      get_number (existing, "pivotY", &spec.pivot_y);
      spec.pivot_x += cur_ox;
      spec.pivot_y += cur_oy;
      spec.has_pivot = TRUE;
    }

  if (! parse_shape_style (r, &spec))
    {
      json_object_unref (existing);
      return FALSE;
    }
  if (str_eq (spec.kind, "path") &&
      (! spec.svg_path || ! *spec.svg_path || strlen (spec.svg_path) > 65536))
    {
      json_object_unref (existing);
      return invalid (r, "svgPath");
    }

  spec.x += cur_ox; spec.y += cur_oy;
  spec.x1 += cur_ox; spec.y1 += cur_oy;
  spec.x2 += cur_ox; spec.y2 += cur_oy;

  if (json_object_has_member (r->args, "points"))
    {
      if (! parse_shape_points (r->args, &spec.points, &spec.n_points))
        {
          json_object_unref (existing);
          return invalid (r, "points");
        }
    }
  else if (json_object_has_member (existing, "points"))
    {
      if (parse_shape_points (existing, &spec.points, &spec.n_points))
        {
          for (i = 0; i < spec.n_points; i++)
            {
              spec.points[i].x += cur_ox;
              spec.points[i].y += cur_oy;
            }
        }
    }

  if (json_object_has_member (r->args, "x") && ! get_number (r->args, "x", &spec.x))
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "x"); }
  if (json_object_has_member (r->args, "y") && ! get_number (r->args, "y", &spec.y))
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "y"); }
  if (json_object_has_member (r->args, "x1") && ! get_number (r->args, "x1", &spec.x1))
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "x1"); }
  if (json_object_has_member (r->args, "y1") && ! get_number (r->args, "y1", &spec.y1))
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "y1"); }
  if (json_object_has_member (r->args, "x2") && ! get_number (r->args, "x2", &spec.x2))
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "x2"); }
  if (json_object_has_member (r->args, "y2") && ! get_number (r->args, "y2", &spec.y2))
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "y2"); }
  if (json_object_has_member (r->args, "width") &&
      (! get_number (r->args, "width", &spec.w) || spec.w < 2.0 || spec.w > GIMP_MAX_IMAGE_SIZE))
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "width"); }
  if (json_object_has_member (r->args, "height") &&
      (! get_number (r->args, "height", &spec.h) || spec.h < 2.0 || spec.h > GIMP_MAX_IMAGE_SIZE))
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "height"); }
  if ((str_eq (spec.kind, "polygon") || str_eq (spec.kind, "polyline")) && ! spec.n_points)
    { g_free (spec.points); json_object_unref (existing); return invalid (r, "points"); }

  if (json_object_has_member (r->args, "svgPath"))
    gimp_matrix3_identity (&placement);
  map_shape_patch (existing, r->args, &placement, cur_ox, cur_oy, &spec);
  updated = shape_metadata (&spec, cur_ox, cur_oy);
  write_source_placement (updated, &placement, sampling);
  if (json_object_equal (existing, updated))
    {
      g_free (spec.points);
      json_object_unref (existing);
      return TRUE;
    }
  reframe = shape_reframes (existing, updated);
  if (reframe && gimp_item_is_position_locked (GIMP_ITEM (layer), NULL))
    {
      g_free (spec.points);
      json_object_unref (existing);
      return fail (r, "TARGET_LOCKED", "Layer position is locked", "layerId");
    }
  g_clear_pointer (&updated, json_object_unref);
  surface = render_shape_spec_cairo (&spec, &new_ox, &new_oy, &bw, &bh);
  if (! surface)
    {
      g_free (spec.points);
      json_object_unref (existing);
      return fail (r, "FAILED", "Cannot re-render shape", "layerId");
    }

  rect.x = 0; rect.y = 0; rect.width = bw; rect.height = bh;
  bounds.x = new_ox; bounds.y = new_oy; bounds.width = bw; bounds.height = bh;
  new_buf = gegl_buffer_new (&rect, gimp_image_get_layer_format (image, TRUE));
  gegl_buffer_set (new_buf, &rect, 0, babl_format ("cairo-ARGB32"),
                   cairo_image_surface_get_data (surface),
                   cairo_image_surface_get_stride (surface));
  cairo_surface_destroy (surface);

  updated = shape_metadata (&spec, new_ox, new_oy);
  if (! gimp_matrix3_is_identity (&placement) ||
      (! reframe && (new_ox != cur_ox || new_oy != cur_oy ||
                     bw != gimp_item_get_width (GIMP_ITEM (layer)) ||
                     bh != gimp_item_get_height (GIMP_ITEM (layer)))))
    {
      GimpMatrix3 mapping;
      GeglBuffer *placed;

      gimp_matrix3_identity (&mapping);
      gimp_matrix3_translate (&mapping, new_ox - cur_ox, new_oy - cur_oy);
      gimp_matrix3_mult (&placement, &mapping);
      if (reframe)
        {
          gdouble left, top, right, bottom;
          shape_bounds (&mapping, 0, 0, bw, bh, &left, &top, &right, &bottom);
          left = floor (left + 1e-8);
          top = floor (top + 1e-8);
          right = ceil (right - 1e-8);
          bottom = ceil (bottom - 1e-8);
          if (fabs (cur_ox + left) > GIMP_MAX_IMAGE_SIZE || fabs (cur_oy + top) > GIMP_MAX_IMAGE_SIZE ||
              right - left > GIMP_MAX_IMAGE_SIZE || bottom - top > GIMP_MAX_IMAGE_SIZE)
            {
              g_free (spec.points);
              json_object_unref (existing);
              g_object_unref (new_buf);
              return invalid (r, "bounds");
            }
          new_ox = cur_ox + (gint) left;
          new_oy = cur_oy + (gint) top;
          bw = MAX (1, (gint) (right - left));
          bh = MAX (1, (gint) (bottom - top));
          gimp_matrix3_translate (&mapping, -left, -top);
        }
      else
        {
          bw = gimp_item_get_width (GIMP_ITEM (layer));
          bh = gimp_item_get_height (GIMP_ITEM (layer));
          new_ox = cur_ox;
          new_oy = cur_oy;
        }
      bounds = (GeglRectangle) { new_ox, new_oy, bw, bh };
      placed = gegl_buffer_new (GEGL_RECTANGLE (0, 0, bw, bh), gegl_buffer_get_format (new_buf));
      if (mapping.coeff[0][1] == 0 && mapping.coeff[1][0] == 0 &&
          mapping.coeff[0][2] == 0 && mapping.coeff[1][2] == 0 &&
          mapping.coeff[0][0] == (gdouble) bw / rect.width &&
          mapping.coeff[1][1] == (gdouble) bh / rect.height)
        gimp_gegl_apply_scale (new_buf, NULL, NULL, placed, sampling,
                               mapping.coeff[0][0], mapping.coeff[1][1]);
      else
        gimp_gegl_apply_transform (new_buf, NULL, NULL, placed, sampling, &mapping);
      g_object_unref (new_buf);
      new_buf = placed;
      write_source_placement (updated, &mapping, sampling);
    }

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Edit shape");
  /* Replacing a drawable buffer directly bypasses gimp_layer_resize().
   * Keep the mask aligned when the stroke padding or geometry changes,
   * otherwise the mask and layer dimensions disagree in the saved XCF. */
  if (gimp_layer_get_mask (layer))
    {
      GimpItem *item = GIMP_ITEM (layer);

      if (bw != gimp_item_get_width (item) || bh != gimp_item_get_height (item))
        gimp_item_resize (GIMP_ITEM (gimp_layer_get_mask (layer)),
                          gimp_get_user_context (image->gimp), GIMP_FILL_TRANSPARENT,
                          bw, bh, cur_ox - new_ox, cur_oy - new_oy);
      else if (new_ox != cur_ox || new_oy != cur_oy)
        gimp_item_translate (item, new_ox - cur_ox, new_oy - cur_oy, TRUE);
    }
  gimp_drawable_set_buffer_full (GIMP_DRAWABLE (layer), TRUE, "Edit shape", new_buf, &bounds, TRUE);
  attach_parasite_json (GIMP_ITEM (layer), SHAPE_PARASITE_NAME, updated, TRUE);
  g_free (spec.points);
  json_object_unref (existing);
  gimp_image_undo_group_end (image);
  g_object_unref (new_buf);
  r->doc->revision++;
  return TRUE;
}
