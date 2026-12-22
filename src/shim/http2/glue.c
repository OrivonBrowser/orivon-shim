/*
 * The bridge between nghttp2 and the module's JavaScript (session.ts). nghttp2 takes C function pointers, so this file
 * registers its callbacks and forwards each to a function the module imports from "h2"; the calls that need nghttp2
 * structures (options, header lists, settings) are built here from flat buffers the JavaScript writes into memory.
 * It follows what Node's src/node_http2.cc does with the same library, and holds no protocol logic of its own.
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <nghttp2/nghttp2.h>

#define IMPORT(name) __attribute__((import_module("h2"), import_name(name)))
#define EXPORT(name) __attribute__((export_name(name)))

IMPORT("on_begin_headers") int h2_on_begin_headers(int user, int stream_id, int category);
IMPORT("on_header") int h2_on_header(int user, int stream_id, const uint8_t *name, int namelen, const uint8_t *value, int valuelen, int flags);
IMPORT("on_frame_recv") int h2_on_frame_recv(int user, int type, int flags, int stream_id, int length);
IMPORT("on_goaway") void h2_on_goaway(int user, uint32_t code, int last_stream_id, const uint8_t *data, int len);
IMPORT("on_ping") void h2_on_ping(int user, int ack, const uint8_t *payload);
IMPORT("on_settings") void h2_on_settings(int user, int ack, const uint32_t *pairs, int count);
IMPORT("on_priority") void h2_on_priority(int user, int stream_id, int parent, int weight, int exclusive);
IMPORT("on_altsvc") void h2_on_altsvc(int user, int stream_id, const uint8_t *origin, int origin_len, const uint8_t *value, int value_len);
IMPORT("on_origin") void h2_on_origin(int user, const uint32_t *pairs, int count);
IMPORT("on_invalid_frame") int h2_on_invalid_frame(int user, int lib_error_code);
IMPORT("on_frame_not_send") void h2_on_frame_not_send(int user, int stream_id, int type, int lib_error_code);
IMPORT("on_frame_send") void h2_on_frame_send(int user);
IMPORT("on_stream_close") void h2_on_stream_close(int user, int stream_id, uint32_t code);
IMPORT("on_data_chunk") void h2_on_data_chunk(int user, int stream_id, const uint8_t *data, int len);
IMPORT("on_error") void h2_on_error(int user, int lib_error_code);
IMPORT("data_read") int h2_data_read(int user, int stream_id, uint8_t *buf, int length, uint32_t *flags);

typedef struct {
  int user;
  int padding_strategy;
  size_t allocated;
  nghttp2_session *session;
} h2_session;

/* The same allocator nghttp2 would use, counting what a session holds for maxSessionMemory. */
#define HEADER 8
static void *h2_malloc(size_t size, void *data) {
  unsigned char *block = malloc(size + HEADER);
  if (block == NULL) return NULL;
  *(size_t *)block = size;
  ((h2_session *)data)->allocated += size;
  return block + HEADER;
}
static void h2_free(void *ptr, void *data) {
  if (ptr == NULL) return;
  unsigned char *block = (unsigned char *)ptr - HEADER;
  ((h2_session *)data)->allocated -= *(size_t *)block;
  free(block);
}
static void *h2_calloc(size_t n, size_t size, void *data) {
  void *ptr = h2_malloc(n * size, data);
  if (ptr != NULL) memset(ptr, 0, n * size);
  return ptr;
}
static void *h2_realloc(void *ptr, size_t size, void *data) {
  if (ptr == NULL) return h2_malloc(size, data);
  unsigned char *block = (unsigned char *)ptr - HEADER;
  size_t before = *(size_t *)block;
  unsigned char *grown = realloc(block, size + HEADER);
  if (grown == NULL) return NULL;
  *(size_t *)grown = size;
  ((h2_session *)data)->allocated += size - before;
  return grown + HEADER;
}

static int frame_stream_id(const nghttp2_frame *frame) {
  return frame->hd.type == NGHTTP2_PUSH_PROMISE ? frame->push_promise.promised_stream_id : frame->hd.stream_id;
}

static int on_begin_headers(nghttp2_session *s, const nghttp2_frame *frame, void *data) {
  h2_session *h = data;
  /* A PUSH_PROMISE opens the promised stream, whose headers are the request the server answers. */
  int category = frame->hd.type == NGHTTP2_HEADERS ? frame->headers.cat : NGHTTP2_HCAT_PUSH_RESPONSE;
  return h2_on_begin_headers(h->user, frame_stream_id(frame), category);
}

static int on_header(nghttp2_session *s, const nghttp2_frame *frame, nghttp2_rcbuf *name, nghttp2_rcbuf *value, uint8_t flags, void *data) {
  h2_session *h = data;
  nghttp2_vec n = nghttp2_rcbuf_get_buf(name);
  nghttp2_vec v = nghttp2_rcbuf_get_buf(value);
  return h2_on_header(h->user, frame_stream_id(frame), n.base, (int)n.len, v.base, (int)v.len, flags);
}

static int on_frame_recv(nghttp2_session *s, const nghttp2_frame *frame, void *data) {
  h2_session *h = data;
  int id = frame_stream_id(frame);
  int status = h2_on_frame_recv(h->user, frame->hd.type, frame->hd.flags, id, (int)frame->hd.length);
  switch (frame->hd.type) {
    case NGHTTP2_GOAWAY:
      h2_on_goaway(h->user, frame->goaway.error_code, frame->goaway.last_stream_id, frame->goaway.opaque_data, (int)frame->goaway.opaque_data_len);
      break;
    case NGHTTP2_PING:
      h2_on_ping(h->user, (frame->hd.flags & NGHTTP2_FLAG_ACK) != 0, frame->ping.opaque_data);
      break;
    case NGHTTP2_SETTINGS: {
      uint32_t pairs[2 * 64];
      size_t niv = frame->settings.niv < 64 ? frame->settings.niv : 64;
      for (size_t i = 0; i < niv; ++i) {
        pairs[2 * i] = (uint32_t)frame->settings.iv[i].settings_id;
        pairs[2 * i + 1] = frame->settings.iv[i].value;
      }
      h2_on_settings(h->user, (frame->hd.flags & NGHTTP2_FLAG_ACK) != 0, pairs, (int)niv);
      break;
    }
    case NGHTTP2_PRIORITY:
      h2_on_priority(h->user, id, frame->priority.pri_spec.stream_id, frame->priority.pri_spec.weight, frame->priority.pri_spec.exclusive);
      break;
    case NGHTTP2_ALTSVC: {
      nghttp2_ext_altsvc *altsvc = (nghttp2_ext_altsvc *)frame->ext.payload;
      h2_on_altsvc(h->user, id, altsvc->origin, (int)altsvc->origin_len, altsvc->field_value, (int)altsvc->field_value_len);
      break;
    }
    case NGHTTP2_ORIGIN: {
      nghttp2_ext_origin *origin = (nghttp2_ext_origin *)frame->ext.payload;
      uint32_t *pairs = malloc(origin->nov * 2 * sizeof(uint32_t) + 4);
      if (pairs == NULL) break;
      for (size_t i = 0; i < origin->nov; ++i) {
        pairs[2 * i] = (uint32_t)(uintptr_t)origin->ov[i].origin;
        pairs[2 * i + 1] = (uint32_t)origin->ov[i].origin_len;
      }
      h2_on_origin(h->user, pairs, (int)origin->nov);
      free(pairs);
      break;
    }
    default:
      break;
  }
  return status ? NGHTTP2_ERR_CALLBACK_FAILURE : 0;
}

static int on_invalid_frame(nghttp2_session *s, const nghttp2_frame *frame, int code, void *data) {
  return h2_on_invalid_frame(((h2_session *)data)->user, code);
}
static int on_frame_not_send(nghttp2_session *s, const nghttp2_frame *frame, int code, void *data) {
  h2_on_frame_not_send(((h2_session *)data)->user, frame->hd.stream_id, frame->hd.type, code);
  return 0;
}
static int on_frame_send(nghttp2_session *s, const nghttp2_frame *frame, void *data) {
  h2_on_frame_send(((h2_session *)data)->user);
  return 0;
}
static int on_stream_close(nghttp2_session *s, int32_t id, uint32_t code, void *data) {
  h2_on_stream_close(((h2_session *)data)->user, id, code);
  return 0;
}
static int on_data_chunk(nghttp2_session *s, uint8_t flags, int32_t id, const uint8_t *chunk, size_t len, void *data) {
  if (len == 0) return 0;
  /* The connection window is given back as it arrives; a stream's only as its reader takes the data. */
  nghttp2_session_consume_connection(s, len);
  h2_on_data_chunk(((h2_session *)data)->user, id, chunk, (int)len);
  return 0;
}
/* A header field nghttp2 finds invalid is ignored, not a stream error. */
static int on_invalid_header(nghttp2_session *s, const nghttp2_frame *frame, nghttp2_rcbuf *name, nghttp2_rcbuf *value, uint8_t flags, void *data) {
  return 0;
}
static int on_error(nghttp2_session *s, int code, const char *message, size_t len, void *data) {
  h2_on_error(((h2_session *)data)->user, code);
  return 0;
}
static ssize_t on_select_padding(nghttp2_session *s, const nghttp2_frame *frame, size_t max, void *data) {
  h2_session *h = data;
  size_t length = frame->hd.length;
  if (h->padding_strategy == 2 /* PADDING_STRATEGY_MAX */) return (ssize_t)max;
  if (h->padding_strategy == 1 /* PADDING_STRATEGY_ALIGNED */) {
    size_t r = (length + 9) % 8;
    if (r == 0) return (ssize_t)length;
    size_t pad = length + (8 - r);
    return (ssize_t)(pad < max ? pad : max);
  }
  return (ssize_t)length;
}

static ssize_t data_source_read(nghttp2_session *s, int32_t id, uint8_t *buf, size_t length, uint32_t *flags, nghttp2_data_source *source, void *data) {
  return h2_data_read(((h2_session *)data)->user, id, buf, (int)length, flags);
}

static nghttp2_session_callbacks *callbacks_for(int padded) {
  static nghttp2_session_callbacks *cache[2];
  if (cache[padded] != NULL) return cache[padded];
  nghttp2_session_callbacks *cb;
  if (nghttp2_session_callbacks_new(&cb) != 0) return NULL;
  nghttp2_session_callbacks_set_on_begin_headers_callback(cb, on_begin_headers);
  nghttp2_session_callbacks_set_on_header_callback2(cb, on_header);
  nghttp2_session_callbacks_set_on_frame_recv_callback(cb, on_frame_recv);
  nghttp2_session_callbacks_set_on_stream_close_callback(cb, on_stream_close);
  nghttp2_session_callbacks_set_on_data_chunk_recv_callback(cb, on_data_chunk);
  nghttp2_session_callbacks_set_on_frame_not_send_callback(cb, on_frame_not_send);
  nghttp2_session_callbacks_set_on_invalid_header_callback2(cb, on_invalid_header);
  nghttp2_session_callbacks_set_error_callback2(cb, on_error);
  nghttp2_session_callbacks_set_on_invalid_frame_recv_callback(cb, on_invalid_frame);
  nghttp2_session_callbacks_set_on_frame_send_callback(cb, on_frame_send);
  if (padded) nghttp2_session_callbacks_set_select_padding_callback(cb, on_select_padding);
  cache[padded] = cb;
  return cb;
}

/* The options of Node's Http2Options, from the uint32 array the JavaScript fills (IDX_OPTIONS_* of node_http2_state.h). */
EXPORT("h2_session_new") h2_session *h2_session_new(int user, int server, const uint32_t *o) {
  enum { MAX_DEFLATE, MAX_RESERVED, MAX_SEND_HEADER_BLOCK, PEER_MAX_STREAMS, PADDING, MAX_PAIRS, MAX_PINGS, MAX_SETTINGS_PENDING, MAX_MEMORY, MAX_SETTINGS, RESET_RATE, RESET_BURST, STRICT_WS, FLAGS };
  uint32_t flags = o[FLAGS];
  h2_session *h = calloc(1, sizeof(h2_session));
  if (h == NULL) return NULL;
  h->user = user;
  nghttp2_option *option;
  if (nghttp2_option_new(&option) != 0) { free(h); return NULL; }
  nghttp2_option_set_no_closed_streams(option, 1);
  nghttp2_option_set_no_auto_window_update(option, 1);
  if (!server) {
    nghttp2_option_set_builtin_recv_extension_type(option, NGHTTP2_ALTSVC);
    nghttp2_option_set_builtin_recv_extension_type(option, NGHTTP2_ORIGIN);
  }
  if (flags & (1u << MAX_DEFLATE)) nghttp2_option_set_max_deflate_dynamic_table_size(option, o[MAX_DEFLATE]);
  if (flags & (1u << MAX_RESERVED)) nghttp2_option_set_max_reserved_remote_streams(option, o[MAX_RESERVED]);
  if (flags & (1u << MAX_SEND_HEADER_BLOCK)) nghttp2_option_set_max_send_header_block_length(option, o[MAX_SEND_HEADER_BLOCK]);
  nghttp2_option_set_peer_max_concurrent_streams(option, 100);
  if (flags & (1u << PEER_MAX_STREAMS)) nghttp2_option_set_peer_max_concurrent_streams(option, o[PEER_MAX_STREAMS]);
  if (flags & (1u << STRICT_WS)) nghttp2_option_set_no_rfc9113_leading_and_trailing_ws_validation(option, o[STRICT_WS]);
  if (flags & (1u << PADDING)) h->padding_strategy = (int)o[PADDING];
  if (flags & (1u << MAX_SETTINGS)) nghttp2_option_set_max_settings(option, o[MAX_SETTINGS]);
  if ((flags & (1u << RESET_BURST)) && (flags & (1u << RESET_RATE)))
    nghttp2_option_set_stream_reset_rate_limit(option, o[RESET_BURST], o[RESET_RATE]);

  nghttp2_mem mem = { h, h2_malloc, h2_free, h2_calloc, h2_realloc };
  nghttp2_session_callbacks *cb = callbacks_for(h->padding_strategy != 0);
  int rv = server ? nghttp2_session_server_new3(&h->session, cb, h, option, &mem)
                  : nghttp2_session_client_new3(&h->session, cb, h, option, &mem);
  nghttp2_option_del(option);
  if (rv != 0) { free(h); return NULL; }
  return h;
}

EXPORT("h2_session_free") void h2_session_free(h2_session *h) {
  nghttp2_session_del(h->session);
  free(h);
}
EXPORT("h2_memory") int h2_memory(h2_session *h) { return (int)h->allocated; }

/* Received bytes. The number consumed, or a negative nghttp2 error. */
EXPORT("h2_recv") int h2_recv(h2_session *h, const uint8_t *data, int len) {
  return (int)nghttp2_session_mem_recv(h->session, data, (size_t)len);
}
/* The next bytes to send: their length, 0 when there are none, with their address in *out. */
EXPORT("h2_send") int h2_send(h2_session *h, const uint8_t **out) {
  return (int)nghttp2_session_mem_send(h->session, out);
}
EXPORT("h2_want_read") int h2_want_read(h2_session *h) { return nghttp2_session_want_read(h->session); }
EXPORT("h2_want_write") int h2_want_write(h2_session *h) { return nghttp2_session_want_write(h->session); }

/* Node's header block: `count` entries of "name\0value\0f", f the one byte of the nv flags. */
static nghttp2_nv *headers_of(const uint8_t *block, int len, int count, size_t *out_count) {
  nghttp2_nv *nva = malloc(sizeof(nghttp2_nv) * (size_t)(count > 0 ? count : 1));
  const uint8_t *p = block, *end = block + len;
  int n = 0;
  while (p < end) {
    if (n >= count) {
      static uint8_t zero = 0;
      nva[0].name = nva[0].value = &zero;
      nva[0].namelen = nva[0].valuelen = 1;
      nva[0].flags = 0;
      *out_count = 1;
      return nva;
    }
    nva[n].name = (uint8_t *)p;
    nva[n].namelen = strnlen((const char *)p, (size_t)(end - p));
    p += nva[n].namelen + 1;
    nva[n].value = (uint8_t *)p;
    nva[n].valuelen = p < end ? strnlen((const char *)p, (size_t)(end - p)) : 0;
    p += nva[n].valuelen + 1;
    nva[n].flags = p < end ? *p : 0;
    p++;
    n++;
  }
  *out_count = (size_t)n;
  return nva;
}

static nghttp2_data_provider provider = { { 0 }, data_source_read };

EXPORT("h2_submit_request") int h2_submit_request(h2_session *h, int parent, int weight, int exclusive, const uint8_t *block, int len, int count, int has_data) {
  nghttp2_priority_spec pri;
  nghttp2_priority_spec_init(&pri, parent, weight, exclusive);
  size_t n;
  nghttp2_nv *nva = headers_of(block, len, count, &n);
  int ret = (int)nghttp2_submit_request(h->session, &pri, nva, n, has_data ? &provider : NULL, NULL);
  free(nva);
  return ret;
}
EXPORT("h2_submit_response") int h2_submit_response(h2_session *h, int id, const uint8_t *block, int len, int count, int has_data) {
  size_t n;
  nghttp2_nv *nva = headers_of(block, len, count, &n);
  int ret = nghttp2_submit_response(h->session, id, nva, n, has_data ? &provider : NULL);
  free(nva);
  return ret;
}
/* A HEADERS frame on an open stream that does not end it: informational headers. */
EXPORT("h2_submit_headers") int h2_submit_headers(h2_session *h, int id, const uint8_t *block, int len, int count) {
  size_t n;
  nghttp2_nv *nva = headers_of(block, len, count, &n);
  int ret = (int)nghttp2_submit_headers(h->session, NGHTTP2_FLAG_NONE, id, NULL, nva, n, NULL);
  free(nva);
  return ret;
}
EXPORT("h2_submit_trailer") int h2_submit_trailer(h2_session *h, int id, const uint8_t *block, int len, int count) {
  size_t n;
  nghttp2_nv *nva = headers_of(block, len, count, &n);
  int ret = nghttp2_submit_trailer(h->session, id, nva, n);
  free(nva);
  return ret;
}
EXPORT("h2_submit_end") int h2_submit_end(h2_session *h, int id) {
  return nghttp2_submit_data(h->session, NGHTTP2_FLAG_END_STREAM, id, &provider);
}
EXPORT("h2_submit_push_promise") int h2_submit_push_promise(h2_session *h, int id, const uint8_t *block, int len, int count) {
  size_t n;
  nghttp2_nv *nva = headers_of(block, len, count, &n);
  int ret = nghttp2_submit_push_promise(h->session, NGHTTP2_FLAG_NONE, id, nva, n, NULL);
  free(nva);
  return ret;
}
EXPORT("h2_submit_priority") int h2_submit_priority(h2_session *h, int id, int parent, int weight, int exclusive, int silent) {
  nghttp2_priority_spec pri;
  nghttp2_priority_spec_init(&pri, parent, weight, exclusive);
  return silent ? nghttp2_session_change_stream_priority(h->session, id, &pri)
                : nghttp2_submit_priority(h->session, NGHTTP2_FLAG_NONE, id, &pri);
}
EXPORT("h2_submit_rst_stream") int h2_submit_rst_stream(h2_session *h, int id, uint32_t code) {
  return nghttp2_submit_rst_stream(h->session, NGHTTP2_FLAG_NONE, id, code);
}
EXPORT("h2_submit_goaway") int h2_submit_goaway(h2_session *h, int last, uint32_t code, const uint8_t *data, int len) {
  if (last <= 0) last = nghttp2_session_get_last_proc_stream_id(h->session);
  return nghttp2_submit_goaway(h->session, NGHTTP2_FLAG_NONE, last, code, data, (size_t)len);
}
EXPORT("h2_submit_ping") int h2_submit_ping(h2_session *h, const uint8_t *payload) {
  return nghttp2_submit_ping(h->session, NGHTTP2_FLAG_NONE, payload);
}
/* `pairs` is `count` (id, value) uint32 pairs. */
EXPORT("h2_submit_settings") int h2_submit_settings(h2_session *h, const uint32_t *pairs, int count) {
  nghttp2_settings_entry *iv = malloc(sizeof(nghttp2_settings_entry) * (size_t)(count > 0 ? count : 1));
  for (int i = 0; i < count; ++i) {
    iv[i].settings_id = (int32_t)pairs[2 * i];
    iv[i].value = pairs[2 * i + 1];
  }
  int ret = nghttp2_submit_settings(h->session, NGHTTP2_FLAG_NONE, iv, (size_t)count);
  free(iv);
  return ret;
}
EXPORT("h2_submit_altsvc") int h2_submit_altsvc(h2_session *h, int id, const uint8_t *origin, int origin_len, const uint8_t *value, int value_len) {
  return nghttp2_submit_altsvc(h->session, NGHTTP2_FLAG_NONE, id, origin, (size_t)origin_len, value, (size_t)value_len);
}
/* `count` origins, each a NUL-terminated string, one after another. */
EXPORT("h2_submit_origin") int h2_submit_origin(h2_session *h, const uint8_t *block, int len, int count) {
  nghttp2_origin_entry *ov = malloc(sizeof(nghttp2_origin_entry) * (size_t)(count > 0 ? count : 1));
  const uint8_t *p = block;
  for (int i = 0; i < count; ++i) {
    ov[i].origin = (uint8_t *)p;
    ov[i].origin_len = strlen((const char *)p);
    p += ov[i].origin_len + 1;
  }
  int ret = nghttp2_submit_origin(h->session, NGHTTP2_FLAG_NONE, ov, (size_t)count);
  free(ov);
  return ret;
}

EXPORT("h2_consume_stream") int h2_consume_stream(h2_session *h, int id, int size) {
  return nghttp2_session_consume_stream(h->session, id, (size_t)size);
}
EXPORT("h2_resume_data") int h2_resume_data(h2_session *h, int id) { return nghttp2_session_resume_data(h->session, id); }
EXPORT("h2_terminate") int h2_terminate(h2_session *h, uint32_t code) { return nghttp2_session_terminate_session(h->session, code); }
EXPORT("h2_set_next_stream_id") int h2_set_next_stream_id(h2_session *h, int id) { return nghttp2_session_set_next_stream_id(h->session, id); }
EXPORT("h2_set_local_window_size") int h2_set_local_window_size(h2_session *h, int size) {
  return nghttp2_session_set_local_window_size(h->session, NGHTTP2_FLAG_NONE, 0, size);
}
EXPORT("h2_local_setting") uint32_t h2_local_setting(h2_session *h, int id) { return nghttp2_session_get_local_settings(h->session, id); }
EXPORT("h2_remote_setting") uint32_t h2_remote_setting(h2_session *h, int id) { return nghttp2_session_get_remote_settings(h->session, id); }

/* IDX_SESSION_STATE_* of node_http2_state.h, in order. */
EXPORT("h2_session_state") void h2_session_state(h2_session *h, double *out) {
  nghttp2_session *s = h->session;
  out[0] = nghttp2_session_get_effective_local_window_size(s);
  out[1] = nghttp2_session_get_effective_recv_data_length(s);
  out[2] = nghttp2_session_get_next_stream_id(s);
  out[3] = nghttp2_session_get_local_window_size(s);
  out[4] = nghttp2_session_get_last_proc_stream_id(s);
  out[5] = nghttp2_session_get_remote_window_size(s);
  out[6] = (double)nghttp2_session_get_outbound_queue_size(s);
  out[7] = (double)nghttp2_session_get_hd_deflate_dynamic_table_size(s);
  out[8] = (double)nghttp2_session_get_hd_inflate_dynamic_table_size(s);
}
/* IDX_STREAM_STATE_* of node_http2_state.h, in order. */
EXPORT("h2_stream_state") void h2_stream_state(h2_session *h, int id, double *out) {
  nghttp2_session *s = h->session;
  nghttp2_stream *str = nghttp2_session_find_stream(s, id);
  if (str == NULL) {
    out[0] = NGHTTP2_STREAM_STATE_IDLE;
    out[1] = out[2] = out[3] = out[4] = out[5] = 0;
    return;
  }
  out[0] = nghttp2_stream_get_state(str);
  out[1] = nghttp2_stream_get_weight(str);
  out[2] = nghttp2_stream_get_sum_dependency_weight(str);
  out[3] = nghttp2_session_get_stream_local_close(s, id);
  out[4] = nghttp2_session_get_stream_remote_close(s, id);
  out[5] = nghttp2_session_get_stream_local_window_size(s, id);
}
EXPORT("h2_strerror") const char *h2_strerror(int code) { return nghttp2_strerror(code); }
EXPORT("h2_version") const char *h2_version(void) { return nghttp2_version(0)->version_str; }
EXPORT("h2_alloc") void *h2_alloc(int size) { return malloc((size_t)(size > 0 ? size : 1)); }
EXPORT("h2_release") void h2_release(void *ptr) { free(ptr); }
