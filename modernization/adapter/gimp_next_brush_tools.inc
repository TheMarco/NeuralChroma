/* SPDX-License-Identifier: GPL-3.0-or-later */
static gboolean
capture_tip (Request *r)
{
  GimpImage *image = r->doc->image;
  GimpChannel *selection = gimp_image_get_mask (image);
  gint n, x=0,y=0,w=gimp_image_get_width (image),h=gimp_image_get_height (image);
  gboolean selected = ! gimp_channel_is_empty (selection);
  gdouble scale;
  GeglRectangle rect;
  g_autofree guchar *pixels=NULL, *coverage=NULL;
  g_autofree gchar *mask=NULL;
  if (selected && ! gimp_item_bounds (GIMP_ITEM (selection),&x,&y,&w,&h)) return invalid (r,"selection");
  scale = MIN (1.0,1024.0/MAX (w,h));
  rect = (GeglRectangle){floor (x*scale),floor (y*scale),MAX (1,round (w*scale)),MAX (1,round (h*scale))};
  n = rect.width*rect.height;
  pixels = g_new (guchar,2*n);
  coverage = g_new (guchar,n);
  gimp_pickable_flush (GIMP_PICKABLE (image));
  gegl_buffer_get (gimp_pickable_get_buffer (GIMP_PICKABLE (image)),&rect,scale,babl_format ("Y'A u8"),
                   pixels,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
  if (selected)
    gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (selection)),&rect,scale,babl_format ("Y u8"),
                     coverage,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
  else memset (coverage,255,n);
  for (gint i=0; i<n; i++)
    coverage[i] = (coverage[i]*pixels[2*i+1]*(255-pixels[2*i])+32512)/65025;
  mask=g_base64_encode (coverage,n);
  json_object_set_string_member (r->data,"mask",mask);
  json_object_set_int_member (r->data,"width",rect.width);
  json_object_set_int_member (r->data,"height",rect.height);
  return TRUE;
}

/* ABR v2 sampled brush, uncompressed big-endian coverage, UTF-16 name. */
static gboolean
write_abr (Request *r)
{
  const gchar *dest=get_string (r->args,"destPath"), *name=get_string (r->args,"name");
  GimpNextPaintExtra extra={0};
  g_autoptr (GBytes) mask=NULL;
  g_autofree gunichar2 *chars=NULL;
  glong len;
  GError *error=NULL;
  g_autoptr (GFile) file=NULL;
  g_autoptr (GFileOutputStream) stream=NULL;
  g_autoptr (GDataOutputStream) data=NULL;
  if (! dest || ! g_path_is_absolute (dest) || ! g_str_has_suffix (dest,".abr") || internal_staging_path (dest))
    return invalid (r,"destPath");
  if (! valid_name (name)) return invalid (r,"name");
  if (! parse_paint_preset (r,&extra)) return FALSE;
  mask=extra.mask;
  if (! mask) return invalid (r,"mask");
  chars=g_utf8_to_utf16 (name,-1,NULL,&len,NULL);
  if (! chars || len>255) return invalid (r,"name");
  file=g_file_new_for_path (dest);
  stream=g_file_create (file,G_FILE_CREATE_NONE,NULL,&error);
  if (! stream) return native_error (r,error,"destPath");
  data=g_data_output_stream_new (G_OUTPUT_STREAM (stream));
#define PUT(bits,value) if (!g_data_output_stream_put_uint##bits (data,value,NULL,&error)) goto failed
#define BYTE(value) if (!g_data_output_stream_put_byte (data,value,NULL,&error)) goto failed
  PUT (16,2); PUT (16,1); PUT (16,2);
  PUT (32,38+2*(len+1)+g_bytes_get_size (mask));
  PUT (32,0); PUT (16,round (100*extra.spacing)); PUT (32,len+1);
  for (glong i=0; i<=len; i++) { PUT (16,chars[i]); }
  BYTE (1);
  PUT (16,0); PUT (16,0); PUT (16,extra.height); PUT (16,extra.width);
  PUT (32,0); PUT (32,0); PUT (32,extra.height); PUT (32,extra.width);
  PUT (16,8); BYTE (0);
#undef BYTE
#undef PUT
  if (! g_output_stream_write_all (G_OUTPUT_STREAM (data),g_bytes_get_data (mask,NULL),
                                    g_bytes_get_size (mask),NULL,NULL,&error) ||
      ! g_output_stream_close (G_OUTPUT_STREAM (data),NULL,&error)) goto failed;
  json_object_set_string_member (r->data,"destPath",dest);
  return TRUE;
failed:
  g_output_stream_close (G_OUTPUT_STREAM (data),NULL,NULL);
  g_file_delete (file,NULL,NULL);
  return native_error (r,error,"destPath");
}
