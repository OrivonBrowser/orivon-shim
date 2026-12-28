/*
 * The TLS engine's C side: OpenSSL (libssl and libcrypto) over memory BIOs, for the JavaScript in ./engine.ts.
 * No socket, no file and no thread: ciphertext goes in and out through orv_feed and orv_drain.
 *
 * A function that answers bytes leaves them in one result buffer (orv_result) and returns their length, or -1
 * when there is nothing. A call that fails returns 0 or a negative number and leaves OpenSSL's error queue for
 * orv_error_pop. Handles are the addresses of the C structures.
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <openssl/bio.h>
#include <openssl/bn.h>
#include <openssl/core_names.h>
#include <openssl/dh.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/ocsp.h>
#include <openssl/pem.h>
#include <openssl/pkcs12.h>
#include <openssl/rand.h>
#include <openssl/rsa.h>
#include <openssl/ssl.h>
#include <openssl/trace.h>
#include <openssl/x509.h>
#include <openssl/x509v3.h>

#define EXPORT(name) __attribute__((export_name(#name)))
#define IMPORT(name) __attribute__((import_module("orivon"), import_name(#name)))

/* Callbacks OpenSSL makes while it runs, answered synchronously by JavaScript. */
IMPORT(psk_client) int js_psk_client(int conn, const char *hint, char *identity, int identity_max, unsigned char *psk, int psk_max);
IMPORT(psk_server) int js_psk_server(int conn, const char *identity, unsigned char *psk, int psk_max);
IMPORT(alpn_select) int js_alpn_select(int conn, const unsigned char *offered, int offered_len);

/* ---- the result buffer ---- */
static struct { unsigned char *data; int length; int room; } out;

static void out_reset(void) { out.length = 0; }
static void out_add(const void *bytes, int count) {
  if (count <= 0) return;
  if (out.length + count > out.room) {
    int room = out.room ? out.room : 1024;
    while (room < out.length + count) room *= 2;
    out.data = realloc(out.data, room);
    if (!out.data) abort();
    out.room = room;
  }
  memcpy(out.data + out.length, bytes, count);
  out.length += count;
}
static void out_str(const char *text) { out_add(text, (int)strlen(text)); }
static int out_set(const void *bytes, int count) { out_reset(); out_add(bytes, count); return out.length; }

EXPORT(orv_result) unsigned char *orv_result(void) { return out.data; }
EXPORT(orv_alloc) void *orv_alloc(int size) { return malloc(size > 0 ? size : 1); }
EXPORT(orv_free) void orv_free(void *pointer) { free(pointer); }
EXPORT(orv_version) int orv_version(void) { return out_set(OpenSSL_version(OPENSSL_VERSION), (int)strlen(OpenSSL_version(OPENSSL_VERSION))); }

/* The oldest queued error as "code\nlibrary\nreason\nfull line", or -1 when the queue is empty. */
EXPORT(orv_error_pop) int orv_error_pop(void) {
  const char *file, *func, *data;
  int line, flags;
  unsigned long code = ERR_get_error_all(&file, &line, &func, &data, &flags);
  if (!code) return -1;
  const char *lib = ERR_lib_error_string(code);
  const char *reason = ERR_reason_error_string(code);
  char head[64], full[512];
  snprintf(head, sizeof head, "%lu\n", code);
  snprintf(full, sizeof full, "error:%08lX:%s:%s:%s:%s:%d:%s", code, lib ? lib : "", func ? func : "",
           reason ? reason : "", file ? file : "", line, (flags & ERR_TXT_STRING) && data ? data : "");
  out_reset();
  out_str(head);
  out_str(lib ? lib : "");
  out_str("\n");
  out_str(reason ? reason : "");
  out_str("\n");
  out_str(full);
  return out.length;
}
EXPORT(orv_error_clear) void orv_error_clear(void) { ERR_clear_error(); }

/* ---- contexts ---- */
typedef struct {
  SSL_CTX *ctx;
  unsigned char ticket_keys[48];
  int has_session_id_context;
} orv_ctx;

static int ticket_cb(SSL *ssl, unsigned char name[16], unsigned char *iv, EVP_CIPHER_CTX *cipher, EVP_MAC_CTX *mac, int encrypt) {
  /* Node's 48-byte ticketKeys: 16 bytes of name, 16 of HMAC-SHA256 key, 16 of AES-128-CBC key. */
  orv_ctx *holder = SSL_CTX_get_app_data(SSL_get_SSL_CTX(ssl));
  unsigned char *keys = holder->ticket_keys;
  OSSL_PARAM params[3];
  params[0] = OSSL_PARAM_construct_octet_string(OSSL_MAC_PARAM_KEY, keys + 16, 16);
  params[1] = OSSL_PARAM_construct_utf8_string(OSSL_MAC_PARAM_DIGEST, "sha256", 0);
  params[2] = OSSL_PARAM_construct_end();
  if (encrypt) {
    memcpy(name, keys, 16);
    if (RAND_bytes(iv, 16) <= 0) return -1;
    if (!EVP_EncryptInit_ex(cipher, EVP_aes_128_cbc(), NULL, keys + 32, iv)) return -1;
  } else {
    if (memcmp(name, keys, 16) != 0) return 0;
    if (!EVP_DecryptInit_ex(cipher, EVP_aes_128_cbc(), NULL, keys + 32, iv)) return -1;
  }
  if (!EVP_MAC_CTX_set_params(mac, params)) return -1;
  return 1;
}

static int new_session_cb(SSL *ssl, SSL_SESSION *session);
static int client_hello_cb(SSL *ssl, int *alert, void *arg);
static void keylog_cb(const SSL *ssl, const char *line);
static int alpn_cb(SSL *ssl, const unsigned char **selected, unsigned char *selected_len, const unsigned char *offered, unsigned int offered_len, void *arg);
static int mark_ticket(SSL *ssl, void *arg);
static SSL_SESSION *get_session_cb(SSL *ssl, const unsigned char *id, int id_len, int *copy);
static int status_cb(SSL *ssl, void *arg);

EXPORT(orv_ctx_new) orv_ctx *orv_ctx_new(int min_version, int max_version) {
  orv_ctx *holder = calloc(1, sizeof *holder);
  if (!holder) return NULL;
  SSL_CTX *ctx = SSL_CTX_new(TLS_method());
  if (!ctx) { free(holder); return NULL; }
  holder->ctx = ctx;
  SSL_CTX_set_app_data(ctx, holder);
  SSL_CTX_set_options(ctx, SSL_OP_NO_SSLv2 | SSL_OP_NO_SSLv3);
  SSL_CTX_set_mode(ctx, SSL_MODE_NO_AUTO_CHAIN | SSL_MODE_ACCEPT_MOVING_WRITE_BUFFER);
  SSL_CTX_clear_mode(ctx, SSL_MODE_NO_AUTO_CHAIN);
  if (!SSL_CTX_set_min_proto_version(ctx, min_version) || !SSL_CTX_set_max_proto_version(ctx, max_version)) return NULL;
  SSL_CTX_set_session_cache_mode(ctx, SSL_SESS_CACHE_CLIENT | SSL_SESS_CACHE_SERVER | SSL_SESS_CACHE_NO_INTERNAL | SSL_SESS_CACHE_NO_AUTO_CLEAR);
  SSL_CTX_sess_set_new_cb(ctx, new_session_cb);
  SSL_CTX_sess_set_get_cb(ctx, get_session_cb);
  SSL_CTX_set_client_hello_cb(ctx, client_hello_cb, NULL);
  SSL_CTX_set_alpn_select_cb(ctx, alpn_cb, NULL);
  SSL_CTX_set_tlsext_status_cb(ctx, status_cb);
  if (RAND_bytes(holder->ticket_keys, 48) <= 0) return NULL;
  SSL_CTX_set_tlsext_ticket_key_evp_cb(ctx, ticket_cb);
  SSL_CTX_set_session_ticket_cb(ctx, mark_ticket, NULL, NULL);
  return holder;
}
EXPORT(orv_ctx_free) void orv_ctx_free(orv_ctx *h) { if (h) { SSL_CTX_free(h->ctx); free(h); } }
EXPORT(orv_ctx_cipher_list) int orv_ctx_cipher_list(orv_ctx *h, const char *list) { return SSL_CTX_set_cipher_list(h->ctx, list); }
EXPORT(orv_ctx_ciphersuites) int orv_ctx_ciphersuites(orv_ctx *h, const char *list) { return SSL_CTX_set_ciphersuites(h->ctx, list); }
EXPORT(orv_ctx_sigalgs) int orv_ctx_sigalgs(orv_ctx *h, const char *list) { return SSL_CTX_set1_sigalgs_list(h->ctx, list); }
EXPORT(orv_ctx_groups) int orv_ctx_groups(orv_ctx *h, const char *list) { return SSL_CTX_set1_groups_list(h->ctx, list); }
EXPORT(orv_ctx_options) void orv_ctx_options(orv_ctx *h, double options) { SSL_CTX_set_options(h->ctx, (uint64_t)options); }
EXPORT(orv_ctx_session_id_context) int orv_ctx_session_id_context(orv_ctx *h, const unsigned char *id, int length) {
  h->has_session_id_context = 1;
  return SSL_CTX_set_session_id_context(h->ctx, id, length > SSL_MAX_SID_CTX_LENGTH ? SSL_MAX_SID_CTX_LENGTH : length);
}
EXPORT(orv_ctx_session_timeout) void orv_ctx_session_timeout(orv_ctx *h, int seconds) { SSL_CTX_set_timeout(h->ctx, seconds); }
EXPORT(orv_ctx_ticket_keys) void orv_ctx_ticket_keys(orv_ctx *h, const unsigned char *keys) { memcpy(h->ticket_keys, keys, 48); }
EXPORT(orv_ctx_get_ticket_keys) int orv_ctx_get_ticket_keys(orv_ctx *h) { return out_set(h->ticket_keys, 48); }
static X509_STORE *own_store(orv_ctx *h);
EXPORT(orv_ctx_partial_chain) void orv_ctx_partial_chain(orv_ctx *h) { X509_STORE_set_flags(own_store(h), X509_V_FLAG_PARTIAL_CHAIN); }

static int password_cb(char *buffer, int size, int rwflag, void *user) {
  const char *pass = user;
  if (!pass) return 0;
  int length = (int)strlen(pass);
  if (length > size) length = size;
  memcpy(buffer, pass, length);
  return length;
}

/* One trust store per built-in root list, built once: parsing 146 roots for every context costs milliseconds. */
static X509_STORE *roots;
EXPORT(orv_roots_add) int orv_roots_add(const char *pem, int length) {
  if (!roots) roots = X509_STORE_new();
  BIO *bio = BIO_new_mem_buf(pem, length);
  X509 *cert;
  int added = 0;
  while ((cert = PEM_read_bio_X509_AUX(bio, NULL, password_cb, NULL)) != NULL) {
    if (X509_STORE_add_cert(roots, cert)) added++;
    X509_free(cert);
  }
  ERR_clear_error();
  BIO_free(bio);
  return added;
}
EXPORT(orv_ctx_use_roots) void orv_ctx_use_roots(orv_ctx *h) {
  if (roots) SSL_CTX_set1_cert_store(h->ctx, roots);
}

/* The context's own store, seeded with the built-in roots when it was sharing theirs. */
static X509_STORE *own_store(orv_ctx *h) {
  X509_STORE *store = SSL_CTX_get_cert_store(h->ctx);
  if (store != roots) return store;
  store = X509_STORE_new();
  STACK_OF(X509_OBJECT) *objects = X509_STORE_get0_objects(roots);
  for (int i = 0; i < sk_X509_OBJECT_num(objects); i++) {
    X509 *cert = X509_OBJECT_get0_X509(sk_X509_OBJECT_value(objects, i));
    if (cert) X509_STORE_add_cert(store, cert);
  }
  SSL_CTX_set_cert_store(h->ctx, store);
  return store;
}

/* A `ca` entry: every certificate of the PEM, trusted and announced to clients as an acceptable issuer. */
EXPORT(orv_ctx_add_ca) int orv_ctx_add_ca(orv_ctx *h, const char *pem, int length) {
  X509_STORE *store = own_store(h);
  BIO *bio = BIO_new_mem_buf(pem, length);
  X509 *cert;
  int added = 0;
  while ((cert = PEM_read_bio_X509_AUX(bio, NULL, password_cb, NULL)) != NULL) {
    X509_STORE_add_cert(store, cert);
    SSL_CTX_add_client_CA(h->ctx, cert);
    X509_free(cert);
    added++;
  }
  BIO_free(bio);
  if (ERR_GET_REASON(ERR_peek_last_error()) == PEM_R_NO_START_LINE) ERR_clear_error();
  return ERR_peek_error() ? -1 : added;
}

EXPORT(orv_ctx_use_cert_chain) int orv_ctx_use_cert_chain(orv_ctx *h, const char *pem, int length) {
  BIO *bio = BIO_new_mem_buf(pem, length);
  X509 *leaf = PEM_read_bio_X509_AUX(bio, NULL, password_cb, NULL);
  if (!leaf) { BIO_free(bio); return 0; }
  int ok = SSL_CTX_use_certificate(h->ctx, leaf);
  if (ok) {
    SSL_CTX_clear_chain_certs(h->ctx);
    X509 *extra;
    while (ok && (extra = PEM_read_bio_X509(bio, NULL, password_cb, NULL)) != NULL) {
      ok = SSL_CTX_add0_chain_cert(h->ctx, extra);
      if (!ok) X509_free(extra);
    }
    if (ok && ERR_GET_REASON(ERR_peek_last_error()) == PEM_R_NO_START_LINE) ERR_clear_error();
  }
  X509_free(leaf);
  BIO_free(bio);
  return ok && !ERR_peek_error();
}
EXPORT(orv_ctx_use_key) int orv_ctx_use_key(orv_ctx *h, const char *pem, int length, const char *passphrase) {
  BIO *bio = BIO_new_mem_buf(pem, length);
  EVP_PKEY *key = PEM_read_bio_PrivateKey(bio, NULL, password_cb, (void *)passphrase);
  BIO_free(bio);
  if (!key) return 0;
  int ok = SSL_CTX_use_PrivateKey(h->ctx, key);
  EVP_PKEY_free(key);
  return ok == 1;
}
EXPORT(orv_ctx_use_pfx) int orv_ctx_use_pfx(orv_ctx *h, const unsigned char *der, int length, const char *passphrase) {
  BIO *bio = BIO_new_mem_buf(der, length);
  PKCS12 *bundle = d2i_PKCS12_bio(bio, NULL);
  BIO_free(bio);
  if (!bundle) return 0;
  EVP_PKEY *key = NULL;
  X509 *cert = NULL;
  STACK_OF(X509) *extra = NULL;
  int ok = PKCS12_parse(bundle, passphrase ? passphrase : "", &key, &cert, &extra);
  PKCS12_free(bundle);
  if (!ok) return 0;
  ok = cert && key && SSL_CTX_use_certificate(h->ctx, cert) && SSL_CTX_use_PrivateKey(h->ctx, key);
  for (int i = 0; ok && i < sk_X509_num(extra); i++) {
    X509 *ca = sk_X509_value(extra, i);
    X509_STORE_add_cert(own_store(h), ca);
    SSL_CTX_add_client_CA(h->ctx, ca);
    ok = SSL_CTX_add1_chain_cert(h->ctx, ca);
  }
  sk_X509_pop_free(extra, X509_free);
  X509_free(cert);
  EVP_PKEY_free(key);
  return ok;
}
EXPORT(orv_ctx_add_crl) int orv_ctx_add_crl(orv_ctx *h, const char *pem, int length) {
  BIO *bio = BIO_new_mem_buf(pem, length);
  X509_CRL *crl = PEM_read_bio_X509_CRL(bio, NULL, password_cb, NULL);
  BIO_free(bio);
  if (!crl) return 0;
  X509_STORE *store = own_store(h);
  int ok = X509_STORE_add_crl(store, crl);
  X509_STORE_set_flags(store, X509_V_FLAG_CRL_CHECK | X509_V_FLAG_CRL_CHECK_ALL);
  X509_CRL_free(crl);
  return ok;
}
/* `dhparam`: PEM parameters, or "auto" (length 0). Node refuses fewer than 1024 bits. Returns -2 for that. */
EXPORT(orv_ctx_dh) int orv_ctx_dh(orv_ctx *h, const char *pem, int length) {
  if (length == 0) return SSL_CTX_set_dh_auto(h->ctx, 1);
  BIO *bio = BIO_new_mem_buf(pem, length);
  EVP_PKEY *params = PEM_read_bio_Parameters(bio, NULL);
  BIO_free(bio);
  if (!params) { ERR_clear_error(); return 0; }
  if (EVP_PKEY_get_bits(params) < 1024) { EVP_PKEY_free(params); return -2; }
  if (!SSL_CTX_set0_tmp_dh_pkey(h->ctx, params)) { EVP_PKEY_free(params); return 0; }
  return 1;
}

/* ---- connections ---- */
typedef struct event { struct event *next; int type; int length; unsigned char data[]; } orv_event;

typedef struct {
  SSL *ssl;
  BIO *in, *wire;
  int server;
  /* 0: answer nothing for the hello; 1: stop at it and wait; 2: stopped; 3: told to go on. */
  int hello_state;
  unsigned char *alpn; int alpn_len; int alpn_callback;
  int psk;
  /* The server's pre-shared key callback knew an identity the client named, which proves nothing of the client yet. */
  int psk_used;
  SSL_SESSION *resume;
  unsigned char *ocsp; int ocsp_len;
  unsigned char *hello_session_id; int hello_session_id_len;
  char *hello_name;
  unsigned char *hello_alpn; int hello_alpn_len;
  int hello_ocsp, hello_ticket;
  int keylog;
  BIO *trace;
  orv_event *first, *last;
  int verify_error;
} orv_conn;

enum { EVENT_SESSION = 1, EVENT_KEYLOG = 2 };

static void push_event(orv_conn *c, int type, const void *data, int length) {
  orv_event *e = malloc(sizeof *e + length);
  if (!e) abort();
  e->next = NULL; e->type = type; e->length = length;
  memcpy(e->data, data, length);
  if (c->last) c->last->next = e; else c->first = e;
  c->last = e;
}
/* The next queued event's type, its bytes in the result buffer; 0 when none is queued. */
EXPORT(orv_next_event) int orv_next_event(orv_conn *c) {
  orv_event *e = c->first;
  if (!e) return 0;
  c->first = e->next;
  if (!c->first) c->last = NULL;
  int type = e->type;
  out_set(e->data, e->length);
  free(e);
  return type;
}
EXPORT(orv_result_length) int orv_result_length(void) { return out.length; }

static orv_conn *conn_of(const SSL *ssl) { return SSL_get_app_data(ssl); }

static int new_session_cb(SSL *ssl, SSL_SESSION *session) {
  orv_conn *c = conn_of(ssl);
  if (!c) return 0;
  int length = i2d_SSL_SESSION(session, NULL);
  if (length <= 0) return 0;
  unsigned char *der = NULL;
  length = i2d_SSL_SESSION(session, &der);
  unsigned int id_len = 0;
  const unsigned char *id = SSL_SESSION_get_id(session, &id_len);
  /* one byte of id length, the id, then the session */
  unsigned char *packed = malloc(1 + id_len + length);
  if (packed) {
    packed[0] = (unsigned char)id_len;
    memcpy(packed + 1, id, id_len);
    memcpy(packed + 1 + id_len, der, length);
    push_event(c, EVENT_SESSION, packed, 1 + id_len + length);
    free(packed);
  }
  OPENSSL_free(der);
  return 0;
}
static SSL_SESSION *get_session_cb(SSL *ssl, const unsigned char *id, int id_len, int *copy) {
  orv_conn *c = conn_of(ssl);
  *copy = 0;
  if (!c || !c->resume) return NULL;
  SSL_SESSION *session = c->resume;
  c->resume = NULL;
  return session;
}
static void keylog_cb(const SSL *ssl, const char *line) {
  orv_conn *c = conn_of(ssl);
  if (!c || !c->keylog) return;
  int length = (int)strlen(line);
  char *with_newline = malloc(length + 1);
  if (!with_newline) return;
  memcpy(with_newline, line, length);
  with_newline[length] = '\n';
  push_event(c, EVENT_KEYLOG, with_newline, length + 1);
  free(with_newline);
}

static int client_hello_cb(SSL *ssl, int *alert, void *arg) {
  orv_conn *c = conn_of(ssl);
  if (!c || c->hello_state == 0 || c->hello_state == 3) return SSL_CLIENT_HELLO_SUCCESS;
  const unsigned char *p;
  size_t len;
  if (SSL_client_hello_get0_ext(ssl, TLSEXT_TYPE_server_name, &p, &len) && len > 5) {
    size_t name_len = ((size_t)p[3] << 8) | p[4];
    if (p[2] == TLSEXT_NAMETYPE_host_name && name_len + 5 <= len) {
      free(c->hello_name);
      c->hello_name = strndup((const char *)p + 5, name_len);
    }
  }
  if (SSL_client_hello_get0_ext(ssl, TLSEXT_TYPE_application_layer_protocol_negotiation, &p, &len) && len > 2) {
    free(c->hello_alpn);
    c->hello_alpn_len = (int)len - 2;
    c->hello_alpn = malloc(c->hello_alpn_len);
    memcpy(c->hello_alpn, p + 2, c->hello_alpn_len);
  }
  c->hello_ocsp = SSL_client_hello_get0_ext(ssl, TLSEXT_TYPE_status_request, &p, &len);
  /* A ticket the client holds, as Node reads it: an empty extension only says tickets are welcome. */
  c->hello_ticket = SSL_client_hello_get0_ext(ssl, TLSEXT_TYPE_session_ticket, &p, &len) && len > 0;
  len = SSL_client_hello_get0_session_id(ssl, &p);
  free(c->hello_session_id);
  c->hello_session_id_len = (int)len;
  c->hello_session_id = malloc(len ? len : 1);
  memcpy(c->hello_session_id, p, len);
  c->hello_state = 2;
  return SSL_CLIENT_HELLO_RETRY;
}
EXPORT(orv_hello_name) int orv_hello_name(orv_conn *c) { return c->hello_name ? out_set(c->hello_name, (int)strlen(c->hello_name)) : -1; }
EXPORT(orv_hello_session_id) int orv_hello_session_id(orv_conn *c) { return out_set(c->hello_session_id, c->hello_session_id_len); }
EXPORT(orv_hello_alpn) int orv_hello_alpn(orv_conn *c) { return c->hello_alpn ? out_set(c->hello_alpn, c->hello_alpn_len) : -1; }
EXPORT(orv_hello_flags) int orv_hello_flags(orv_conn *c) { return (c->hello_ocsp ? 1 : 0) | (c->hello_ticket ? 2 : 0); }
EXPORT(orv_hello_wait) void orv_hello_wait(orv_conn *c) { c->hello_state = 1; }
EXPORT(orv_hello_continue) void orv_hello_continue(orv_conn *c) { c->hello_state = 3; }

static int alpn_cb(SSL *ssl, const unsigned char **selected, unsigned char *selected_len, const unsigned char *offered, unsigned int offered_len, void *arg) {
  orv_conn *c = conn_of(ssl);
  if (!c) return SSL_TLSEXT_ERR_NOACK;
  if (c->alpn_callback) {
    int at = js_alpn_select((int)(intptr_t)c, offered, (int)offered_len);
    /* The answer is the offset of a length byte of the client's list, and its name ends inside the list: OpenSSL
       copies what it is pointed at into the handshake without looking. */
    unsigned int entry = 0;
    while (entry < offered_len && entry != (unsigned int)at) entry += 1 + offered[entry];
    if (at < 0 || entry >= offered_len || entry + 1 + offered[entry] > offered_len) return SSL_TLSEXT_ERR_ALERT_FATAL;
    *selected_len = offered[at];
    *selected = offered + at + 1;
    return SSL_TLSEXT_ERR_OK;
  }
  if (!c->alpn_len) return SSL_TLSEXT_ERR_NOACK;
  unsigned char *chosen;
  if (SSL_select_next_proto(&chosen, selected_len, c->alpn, c->alpn_len, offered, offered_len) != OPENSSL_NPN_NEGOTIATED)
    return SSL_TLSEXT_ERR_ALERT_FATAL;
  *selected = chosen;
  return SSL_TLSEXT_ERR_OK;
}

static int status_cb(SSL *ssl, void *arg) {
  orv_conn *c = conn_of(ssl);
  if (!c) return SSL_TLSEXT_ERR_NOACK;
  if (SSL_is_server(ssl)) {
    if (!c->ocsp) return SSL_TLSEXT_ERR_NOACK;
    unsigned char *copy = OPENSSL_memdup(c->ocsp, c->ocsp_len);
    SSL_set_tlsext_status_ocsp_resp(ssl, copy, c->ocsp_len);
    return SSL_TLSEXT_ERR_OK;
  }
  return 1;
}

/* Whether the handshake ran on the key the server's callback gave. In TLS 1.3 OpenSSL takes such a key for SHA-256 and,
   where the suite has another digest, goes on without it: to a ticket, or to a handshake that proves no key. The tickets
   of a connection that ran on such a key say so, and one resumed by them counts as it did. */
#define PSK_MARK "psk"
static int psk_authenticated(orv_conn *c, const SSL_CIPHER *cipher) {
  if (!cipher) return 0;
  if (SSL_CIPHER_get_auth_nid(cipher) == NID_auth_psk) return 1;
  if (!c->server || SSL_version(c->ssl) != TLS1_3_VERSION || !SSL_session_reused(c->ssl)) return 0;
  if (c->psk_used && EVP_MD_is_a(SSL_CIPHER_get_handshake_digest(cipher), "SHA256")) return 1;
  void *mark = NULL;
  size_t length = 0;
  return SSL_SESSION_get0_ticket_appdata(SSL_get_session(c->ssl), &mark, &length) && length == strlen(PSK_MARK) &&
         memcmp(mark, PSK_MARK, length) == 0;
}
static int mark_ticket(SSL *ssl, void *arg) {
  (void)arg;
  orv_conn *c = conn_of(ssl);
  if (!c || !psk_authenticated(c, SSL_get_current_cipher(ssl))) return 1;
  return SSL_SESSION_set1_ticket_appdata(SSL_get_session(ssl), PSK_MARK, strlen(PSK_MARK));
}

static unsigned int psk_client(SSL *ssl, const char *hint, char *identity, unsigned int identity_max, unsigned char *psk, unsigned int psk_max) {
  int length = js_psk_client((int)(intptr_t)conn_of(ssl), hint, identity, (int)identity_max, psk, (int)psk_max);
  return length < 0 ? 0 : (unsigned int)length;
}
static unsigned int psk_server(SSL *ssl, const char *identity, unsigned char *psk, unsigned int psk_max) {
  int length = js_psk_server((int)(intptr_t)conn_of(ssl), identity, psk, (int)psk_max);
  if (length > 0) conn_of(ssl)->psk_used = 1;
  return length < 0 ? 0 : (unsigned int)length;
}

static int verify_cb(int ok, X509_STORE_CTX *store) { return 1; }

/* 0 asks for no certificate, 1 asks for the peer's, 2 also refuses a client that sends none, as Node's
   requestCert with rejectUnauthorized does. */
static int verify_mode(int verify) {
  return verify ? SSL_VERIFY_PEER | (verify == 2 ? SSL_VERIFY_FAIL_IF_NO_PEER_CERT : 0) : SSL_VERIFY_NONE;
}
EXPORT(orv_conn_new) orv_conn *orv_conn_new(orv_ctx *h, int server, int verify) {
  orv_conn *c = calloc(1, sizeof *c);
  if (!c) return NULL;
  c->server = server;
  c->ssl = SSL_new(h->ctx);
  if (!c->ssl) { free(c); return NULL; }
  c->in = BIO_new(BIO_s_mem());
  c->wire = BIO_new(BIO_s_mem());
  SSL_set_bio(c->ssl, c->in, c->wire);
  SSL_set_app_data(c->ssl, c);
  SSL_set_verify(c->ssl, verify_mode(verify), verify_cb);
  /* A server resumes only sessions of its own context; a client's must stay empty for a PSK to be usable. */
  if (server && !h->has_session_id_context) SSL_set_session_id_context(c->ssl, (const unsigned char *)"orivon", 6);
  if (server) SSL_set_accept_state(c->ssl); else SSL_set_connect_state(c->ssl);
  return c;
}
EXPORT(orv_conn_free) void orv_conn_free(orv_conn *c) {
  if (!c) return;
  SSL_free(c->ssl);
  orv_event *e = c->first;
  while (e) { orv_event *next = e->next; free(e); e = next; }
  free(c->alpn); free(c->ocsp); free(c->hello_session_id); free(c->hello_name); free(c->hello_alpn);
  SSL_SESSION_free(c->resume);
  if (c->trace) BIO_free(c->trace);
  free(c);
}
EXPORT(orv_conn_set_name) int orv_conn_set_name(orv_conn *c, const char *name) { return (int)SSL_set_tlsext_host_name(c->ssl, name); }
EXPORT(orv_conn_set_alpn) int orv_conn_set_alpn(orv_conn *c, const unsigned char *wire, int length) {
  if (c->server) {
    free(c->alpn);
    c->alpn = malloc(length ? length : 1);
    memcpy(c->alpn, wire, length);
    c->alpn_len = length;
    return 1;
  }
  return SSL_set_alpn_protos(c->ssl, wire, length) == 0;
}
EXPORT(orv_conn_alpn_callback) void orv_conn_alpn_callback(orv_conn *c) { c->alpn_callback = 1; }
EXPORT(orv_conn_psk) void orv_conn_psk(orv_conn *c, const char *hint) {
  if (c->server) {
    SSL_set_psk_server_callback(c->ssl, psk_server);
    if (hint) SSL_use_psk_identity_hint(c->ssl, hint);
  } else SSL_set_psk_client_callback(c->ssl, psk_client);
}
EXPORT(orv_conn_keylog) void orv_conn_keylog(orv_conn *c) {
  c->keylog = 1;
  SSL_CTX_set_keylog_callback(SSL_get_SSL_CTX(c->ssl), keylog_cb);
}
EXPORT(orv_conn_set_context) int orv_conn_set_context(orv_conn *c, orv_ctx *h) {
  /* Node's SNI swap: the certificate and key, the trust and the acceptable issuers of the new context. */
  if (!SSL_set_SSL_CTX(c->ssl, h->ctx)) return 0;
  SSL_set1_verify_cert_store(c->ssl, SSL_CTX_get_cert_store(h->ctx));
  STACK_OF(X509_NAME) *names = SSL_dup_CA_list(SSL_CTX_get_client_CA_list(h->ctx));
  SSL_set_client_CA_list(c->ssl, names);
  SSL_set_options(c->ssl, SSL_CTX_get_options(h->ctx));
  return 1;
}
EXPORT(orv_conn_set_key_cert) int orv_conn_set_key_cert(orv_conn *c, orv_ctx *h) {
  /* Node's setKeyCert: the certificate, key and chain, written into the connection's own table. ALPNCallback runs after
     OpenSSL may have picked an entry of that table, which swapping the whole SSL_CTX would free under it. */
  X509 *cert = SSL_CTX_get0_certificate(h->ctx);
  EVP_PKEY *key = SSL_CTX_get0_privatekey(h->ctx);
  STACK_OF(X509) *chain = NULL;
  if (!cert) return 1;
  SSL_CTX_get0_chain_certs(h->ctx, &chain);
  return SSL_use_certificate(c->ssl, cert) && (!key || SSL_use_PrivateKey(c->ssl, key)) && SSL_set1_chain(c->ssl, chain);
}
EXPORT(orv_conn_set_verify) void orv_conn_set_verify(orv_conn *c, int verify) {
  SSL_set_verify(c->ssl, verify_mode(verify), verify_cb);
}
static int set_session(orv_conn *c, const unsigned char *der, int length, int server) {
  const unsigned char *p = der;
  SSL_SESSION *session = d2i_SSL_SESSION(NULL, &p, length);
  if (!session) { ERR_clear_error(); return 0; }
  if (server) { SSL_SESSION_free(c->resume); c->resume = session; return 1; }
  int ok = SSL_set_session(c->ssl, session);
  SSL_SESSION_free(session);
  return ok;
}
EXPORT(orv_conn_set_session) int orv_conn_set_session(orv_conn *c, const unsigned char *der, int length) { return set_session(c, der, length, 0); }
EXPORT(orv_conn_offer_session) int orv_conn_offer_session(orv_conn *c, const unsigned char *der, int length) { return set_session(c, der, length, 1); }
EXPORT(orv_conn_request_ocsp) void orv_conn_request_ocsp(orv_conn *c) { SSL_set_tlsext_status_type(c->ssl, TLSEXT_STATUSTYPE_ocsp); }
EXPORT(orv_conn_set_ocsp) void orv_conn_set_ocsp(orv_conn *c, const unsigned char *response, int length) {
  free(c->ocsp);
  c->ocsp = malloc(length ? length : 1);
  memcpy(c->ocsp, response, length);
  c->ocsp_len = length;
}
EXPORT(orv_conn_get_ocsp) int orv_conn_get_ocsp(orv_conn *c) {
  const unsigned char *response;
  long length = SSL_get_tlsext_status_ocsp_resp(c->ssl, &response);
  return length < 0 || !response ? -1 : out_set(response, (int)length);
}
static void trace_cb(int write_p, int version, int content_type, const void *buf, size_t len, SSL *ssl, void *arg) {
  SSL_trace(write_p, version, content_type, buf, len, ssl, arg);
}
EXPORT(orv_conn_trace) void orv_conn_trace(orv_conn *c) {
  if (c->trace) return;
  c->trace = BIO_new(BIO_s_mem());
  SSL_set_msg_callback(c->ssl, trace_cb);
  SSL_set_msg_callback_arg(c->ssl, c->trace);
}
EXPORT(orv_conn_read_trace) int orv_conn_read_trace(orv_conn *c) {
  if (!c->trace) return -1;
  char *data;
  long length = BIO_get_mem_data(c->trace, &data);
  if (length <= 0) return -1;
  out_set(data, (int)length);
  (void)BIO_reset(c->trace);
  return out.length;
}

/* Ciphertext from the peer. */
EXPORT(orv_feed) int orv_feed(orv_conn *c, const unsigned char *bytes, int length) { return BIO_write(c->in, bytes, length); }
/* Ciphertext to send; -1 when there is none. */
EXPORT(orv_drain) int orv_drain(orv_conn *c) {
  char *data;
  long length = BIO_get_mem_data(c->wire, &data);
  if (length <= 0) return -1;
  out_set(data, (int)length);
  (void)BIO_reset(c->wire);
  return out.length;
}
/* 1 done, 0 wants more input, 2 stopped at the client hello, -1 failed (read the error queue). */
EXPORT(orv_handshake) int orv_handshake(orv_conn *c) {
  int done = SSL_do_handshake(c->ssl);
  if (done == 1) return 1;
  switch (SSL_get_error(c->ssl, done)) {
    case SSL_ERROR_WANT_READ: case SSL_ERROR_WANT_WRITE: return 0;
    case SSL_ERROR_WANT_CLIENT_HELLO_CB: return 2;
    default: return -1;
  }
}
/* Plaintext: the bytes in the result buffer and their count; 0 wants more input; -2 the peer's close_notify; -1 failed. */
EXPORT(orv_read) int orv_read(orv_conn *c) {
  static unsigned char chunk[16 * 1024 + 2048];
  int got = SSL_read(c->ssl, chunk, sizeof chunk);
  if (got > 0) return out_set(chunk, got);
  switch (SSL_get_error(c->ssl, got)) {
    case SSL_ERROR_WANT_READ: case SSL_ERROR_WANT_WRITE: case SSL_ERROR_WANT_CLIENT_HELLO_CB: return 0;
    case SSL_ERROR_ZERO_RETURN: return -2;
    default: return -1;
  }
}
/* The bytes written, 0 when the connection wants input first, -1 failed. */
EXPORT(orv_write) int orv_write(orv_conn *c, const unsigned char *bytes, int length) {
  size_t wrote = 0;
  if (SSL_write_ex(c->ssl, bytes, length, &wrote)) return (int)wrote;
  switch (SSL_get_error(c->ssl, 0)) {
    case SSL_ERROR_WANT_READ: case SSL_ERROR_WANT_WRITE: return 0;
    default: return -1;
  }
}
EXPORT(orv_shutdown) int orv_shutdown(orv_conn *c) { return SSL_shutdown(c->ssl); }
EXPORT(orv_renegotiate) int orv_renegotiate(orv_conn *c) { return SSL_renegotiate(c->ssl); }
EXPORT(orv_renegotiate_pending) int orv_renegotiate_pending(orv_conn *c) { return SSL_renegotiate_pending(c->ssl); }
EXPORT(orv_is_init_finished) int orv_is_init_finished(orv_conn *c) { return SSL_is_init_finished(c->ssl); }

/* ---- what the handshake established ---- */
EXPORT(orv_verify_result) int orv_verify_result(orv_conn *c) {
  /* A peer that presented no certificate is UNABLE_TO_GET_ISSUER_CERT unless a pre-shared key authenticated it. A
     resumed session alone says so only to a client, whose session came from a handshake it verified: a server's
     ticket goes to anonymous clients too. */
  if (SSL_get0_peer_certificate(c->ssl) == NULL) {
    if (psk_authenticated(c, SSL_get_current_cipher(c->ssl)) || (!c->server && SSL_session_reused(c->ssl))) return X509_V_OK;
    return X509_V_ERR_UNABLE_TO_GET_ISSUER_CERT;
  }
  return (int)SSL_get_verify_result(c->ssl);
}
EXPORT(orv_verify_text) int orv_verify_text(int code) {
  const char *text = X509_verify_cert_error_string(code);
  return out_set(text, (int)strlen(text));
}
EXPORT(orv_protocol) int orv_protocol(orv_conn *c) {
  const char *name = SSL_get_version(c->ssl);
  return out_set(name, (int)strlen(name));
}
/* "openssl name\nstandard name\nversion" */
EXPORT(orv_cipher) int orv_cipher(orv_conn *c) {
  const SSL_CIPHER *cipher = SSL_get_current_cipher(c->ssl);
  if (!cipher) return -1;
  out_reset();
  out_str(SSL_CIPHER_get_name(cipher));
  out_str("\n");
  out_str(SSL_CIPHER_standard_name(cipher) ? SSL_CIPHER_standard_name(cipher) : "");
  out_str("\n");
  out_str(SSL_CIPHER_get_version(cipher));
  return out.length;
}
EXPORT(orv_alpn) int orv_alpn(orv_conn *c) {
  const unsigned char *name;
  unsigned int length;
  SSL_get0_alpn_selected(c->ssl, &name, &length);
  return length ? out_set(name, (int)length) : -1;
}
EXPORT(orv_servername) int orv_servername(orv_conn *c) {
  const char *name = SSL_get_servername(c->ssl, TLSEXT_NAMETYPE_host_name);
  return name ? out_set(name, (int)strlen(name)) : -1;
}
EXPORT(orv_reused) int orv_reused(orv_conn *c) { return SSL_session_reused(c->ssl); }
EXPORT(orv_session) int orv_session(orv_conn *c) {
  SSL_SESSION *session = SSL_get_session(c->ssl);
  if (!session) return -1;
  unsigned char *der = NULL;
  int length = i2d_SSL_SESSION(session, &der);
  if (length <= 0) return -1;
  out_set(der, length);
  OPENSSL_free(der);
  return length;
}
EXPORT(orv_ticket) int orv_ticket(orv_conn *c) {
  SSL_SESSION *session = SSL_get_session(c->ssl);
  if (!session) return -1;
  const unsigned char *ticket;
  size_t length;
  SSL_SESSION_get0_ticket(session, &ticket, &length);
  return ticket && length ? out_set(ticket, (int)length) : -1;
}
EXPORT(orv_finished) int orv_finished(orv_conn *c, int peer) {
  unsigned char buffer[EVP_MAX_MD_SIZE];
  size_t length = peer ? SSL_get_peer_finished(c->ssl, buffer, sizeof buffer) : SSL_get_finished(c->ssl, buffer, sizeof buffer);
  return length ? out_set(buffer, (int)length) : -1;
}
EXPORT(orv_export_keying_material) int orv_export_keying_material(orv_conn *c, int length, const char *label, int label_len, const unsigned char *context, int context_len) {
  unsigned char *buffer = malloc(length ? length : 1);
  if (!buffer) return -1;
  int ok = SSL_export_keying_material(c->ssl, buffer, length, label, label_len, context, context_len < 0 ? 0 : context_len, context_len >= 0);
  int result = ok == 1 ? out_set(buffer, length) : -1;
  free(buffer);
  return result;
}
EXPORT(orv_set_max_send_fragment) int orv_set_max_send_fragment(orv_conn *c, int size) { return (int)SSL_set_max_send_fragment(c->ssl, size); }
/* "type\nname\nsize", empty when the key exchange sent no temporary key. */
EXPORT(orv_ephemeral) int orv_ephemeral(orv_conn *c) {
  out_reset();
  EVP_PKEY *key = NULL;
  if (c->server || !SSL_get_peer_tmp_key(c->ssl, &key) || !key) return 0;
  int id = EVP_PKEY_get_id(key);
  char size[24];
  snprintf(size, sizeof size, "%d", EVP_PKEY_get_bits(key));
  if (id == EVP_PKEY_DH) {
    out_str("DH\n\n"); out_str(size);
  } else if (id == EVP_PKEY_EC) {
    char group[80] = "";
    EVP_PKEY_get_group_name(key, group, sizeof group, NULL);
    out_str("ECDH\n"); out_str(group); out_str("\n"); out_str(size);
  } else if (id == EVP_PKEY_X25519 || id == EVP_PKEY_X448) {
    out_str("ECDH\n"); out_str(OBJ_nid2sn(id)); out_str("\n"); out_str(size);
  }
  EVP_PKEY_free(key);
  return out.length;
}
/* Node's getSharedSigalgs, one name per line. */
EXPORT(orv_shared_sigalgs) int orv_shared_sigalgs(orv_conn *c) {
  out_reset();
  int count = SSL_get_shared_sigalgs(c->ssl, 0, NULL, NULL, NULL, NULL, NULL);
  for (int i = 0; i < count; i++) {
    int sig = 0, hash = 0;
    SSL_get_shared_sigalgs(c->ssl, i, &sig, &hash, NULL, NULL, NULL);
    const char *name = NULL;
    switch (sig) {
      case EVP_PKEY_RSA: name = "RSA"; break;
      case EVP_PKEY_RSA_PSS: name = "RSA-PSS"; break;
      case EVP_PKEY_DSA: name = "DSA"; break;
      case EVP_PKEY_EC: name = "ECDSA"; break;
      case NID_ED25519: name = "Ed25519"; break;
      case NID_ED448: name = "Ed448"; break;
      case NID_id_GostR3410_2001: name = "gost2001"; break;
      case NID_id_GostR3410_2012_256: name = "gost2012_256"; break;
      case NID_id_GostR3410_2012_512: name = "gost2012_512"; break;
      default: name = "UNDEF"; break;
    }
    if (i) out_str("\n");
    out_str(name);
    if (hash != NID_undef) { out_str("+"); out_str(OBJ_nid2sn(hash)); } else out_str("+UNDEF");
  }
  return out.length;
}

/* ---- certificates as Node's getPeerCertificate() lays them out, in JSON ---- */
static void json_string(const unsigned char *text, int length) {
  out_str("\"");
  for (int i = 0; i < length; i++) {
    unsigned char ch = text[i];
    char escape[8];
    if (ch == '"' || ch == '\\') { escape[0] = '\\'; escape[1] = (char)ch; out_add(escape, 2); }
    else if (ch < 0x20) { snprintf(escape, sizeof escape, "\\u%04x", ch); out_str(escape); }
    else out_add(&ch, 1);
  }
  out_str("\"");
}
static void json_cstring(const char *text) { json_string((const unsigned char *)text, (int)strlen(text)); }
static void json_bio(const char *key, BIO *bio) {
  char *data;
  long length = BIO_get_mem_data(bio, &data);
  out_str(",\""); out_str(key); out_str("\":");
  json_string((const unsigned char *)data, (int)length);
  (void)BIO_reset(bio);
}
static void json_hex(const char *key, const unsigned char *bytes, int length, int colons) {
  out_str(",\""); out_str(key); out_str("\":\"");
  static const char digits[] = "0123456789ABCDEF";
  for (int i = 0; i < length; i++) {
    char pair[3] = { digits[bytes[i] >> 4], digits[bytes[i] & 15], ':' };
    out_add(pair, colons && i + 1 < length ? 3 : 2);
  }
  out_str("\"");
}
/* [["CN","localhost"],...] */
static void json_name(const char *key, X509_NAME *name) {
  out_str(",\""); out_str(key); out_str("\":[");
  for (int i = 0; i < X509_NAME_entry_count(name); i++) {
    X509_NAME_ENTRY *entry = X509_NAME_get_entry(name, i);
    ASN1_OBJECT *object = X509_NAME_ENTRY_get_object(entry);
    char oid[128];
    int nid = OBJ_obj2nid(object);
    const char *label = nid == NID_undef ? NULL : OBJ_nid2sn(nid);
    if (!label) { OBJ_obj2txt(oid, sizeof oid, object, 1); label = oid; }
    unsigned char *utf8 = NULL;
    int length = ASN1_STRING_to_UTF8(&utf8, X509_NAME_ENTRY_get_data(entry));
    if (i) out_str(",");
    out_str("[");
    json_cstring(label);
    out_str(",");
    json_string(utf8 ? utf8 : (const unsigned char *)"", length > 0 ? length : 0);
    out_str("]");
    OPENSSL_free(utf8);
  }
  out_str("]");
}
/* The extension's value as it is: ./certificate.ts prints the names in it, quoted as Node quotes them, which
   OpenSSL's own printer does not. */
static void json_extension(const char *key, X509 *cert, int nid) {
  int at = X509_get_ext_by_NID(cert, nid, -1);
  if (at < 0) return;
  ASN1_OCTET_STRING *value = X509_EXTENSION_get_data(X509_get_ext(cert, at));
  json_hex(key, ASN1_STRING_get0_data(value), ASN1_STRING_length(value), 0);
}
static void json_bytes_hex(const char *key, int (*encode)(const void *, unsigned char **), const void *object) {
  unsigned char *der = NULL;
  int length = encode(object, &der);
  if (length > 0) json_hex(key, der, length, 0);
  OPENSSL_free(der);
}
static int encode_cert(const void *cert, unsigned char **der) { return i2d_X509((X509 *)cert, der); }
static int encode_pubkey(const void *key, unsigned char **der) { return i2d_PUBKEY((EVP_PKEY *)key, der); }

static void json_certificate(X509 *cert) {
  BIO *bio = BIO_new(BIO_s_mem());
  out_str("{\"ca\":");
  out_str(X509_check_ca(cert) == 1 ? "true" : "false");
  json_name("subject", X509_get_subject_name(cert));
  json_name("issuer", X509_get_issuer_name(cert));
  json_extension("altNames", cert, NID_subject_alt_name);
  json_extension("accessDescriptions", cert, NID_info_access);
  ASN1_TIME_print(bio, X509_get0_notBefore(cert)); json_bio("valid_from", bio);
  ASN1_TIME_print(bio, X509_get0_notAfter(cert)); json_bio("valid_to", bio);
  unsigned char digest[EVP_MAX_MD_SIZE];
  unsigned int length;
  if (X509_digest(cert, EVP_sha1(), digest, &length)) json_hex("fingerprint", digest, length, 1);
  if (X509_digest(cert, EVP_sha256(), digest, &length)) json_hex("fingerprint256", digest, length, 1);
  if (X509_digest(cert, EVP_sha512(), digest, &length)) json_hex("fingerprint512", digest, length, 1);
  EXTENDED_KEY_USAGE *usage = X509_get_ext_d2i(cert, NID_ext_key_usage, NULL, NULL);
  if (usage) {
    out_str(",\"ext_key_usage\":[");
    for (int i = 0; i < sk_ASN1_OBJECT_num(usage); i++) {
      char oid[128];
      OBJ_obj2txt(oid, sizeof oid, sk_ASN1_OBJECT_value(usage, i), 1);
      if (i) out_str(",");
      json_cstring(oid);
    }
    out_str("]");
    EXTENDED_KEY_USAGE_free(usage);
  }
  BIGNUM *serial = ASN1_INTEGER_to_BN(X509_get0_serialNumber(cert), NULL);
  if (serial) {
    char *hex = BN_bn2hex(serial);
    out_str(",\"serialNumber\":");
    json_cstring(hex);
    OPENSSL_free(hex);
    BN_free(serial);
  }
  json_bytes_hex("raw", encode_cert, cert);
  EVP_PKEY *key = X509_get0_pubkey(cert);
  if (key) {
    char number[24];
    int id = EVP_PKEY_get_base_id(key);
    if (id == EVP_PKEY_RSA || id == EVP_PKEY_RSA_PSS) {
      BIGNUM *n = NULL, *e = NULL;
      EVP_PKEY_get_bn_param(key, OSSL_PKEY_PARAM_RSA_N, &n);
      EVP_PKEY_get_bn_param(key, OSSL_PKEY_PARAM_RSA_E, &e);
      if (n && e) {
        char *hex = BN_bn2hex(n);
        out_str(",\"modulus\":"); json_cstring(hex);
        OPENSSL_free(hex);
        snprintf(number, sizeof number, "%d", BN_num_bits(n));
        out_str(",\"bits\":"); out_str(number);
        hex = BN_bn2hex(e);
        const char *digits = hex;
        while (*digits == '0' && digits[1]) digits++;
        out_str(",\"exponent\":\"0x"); 
        for (; *digits; digits++) { char low = (char)(*digits >= 'A' && *digits <= 'F' ? *digits + 32 : *digits); out_add(&low, 1); }
        out_str("\"");
        OPENSSL_free(hex);
        json_bytes_hex("pubkey", encode_pubkey, key);
      }
      BN_free(n); BN_free(e);
    } else if (id == EVP_PKEY_EC) {
      char group[80] = "";
      EVP_PKEY_get_group_name(key, group, sizeof group, NULL);
      snprintf(number, sizeof number, "%d", EVP_PKEY_get_bits(key));
      out_str(",\"bits\":"); out_str(number);
      int nid = OBJ_sn2nid(group);
      out_str(",\"asn1Curve\":"); json_cstring(group);
      const char *nist = EC_curve_nid2nist(nid);
      if (nist) { out_str(",\"nistCurve\":"); json_cstring(nist); }
      unsigned char point[256];
      size_t point_len = 0;
      if (EVP_PKEY_get_octet_string_param(key, OSSL_PKEY_PARAM_PUB_KEY, point, sizeof point, &point_len))
        json_hex("pubkey", point, (int)point_len, 0);
    }
  }
  out_str("}");
  BIO_free(bio);
  ERR_clear_error();
}

/* The peer's certificate chain, leaf first, as a JSON array; `[]` when it presented none. */
EXPORT(orv_peer_chain) int orv_peer_chain(orv_conn *c) {
  out_reset();
  out_str("[");
  X509 *leaf = SSL_get0_peer_certificate(c->ssl);
  if (leaf) {
    /* The verified chain ends at its trust anchor; an unverified one is what the peer sent. */
    STACK_OF(X509) *chain = SSL_get0_verified_chain(c->ssl);
    if (!chain || sk_X509_num(chain) == 0) chain = SSL_get_peer_cert_chain(c->ssl);
    json_certificate(leaf);
    X509 *current = leaf;
    int count = chain ? sk_X509_num(chain) : 0;
    for (int step = 0; step < count + 1 && X509_check_issued(current, current) != X509_V_OK; step++) {
      X509 *next = NULL;
      for (int i = 0; i < count && !next; i++) {
        X509 *candidate = sk_X509_value(chain, i);
        if (candidate != current && X509_check_issued(candidate, current) == X509_V_OK) next = candidate;
      }
      if (!next) break;
      out_str(",");
      json_certificate(next);
      current = next;
    }
  }
  out_str("]");
  return out.length;
}
EXPORT(orv_local_certificate) int orv_local_certificate(orv_conn *c) {
  X509 *cert = SSL_get_certificate(c->ssl);
  out_reset();
  if (!cert) return -1;
  json_certificate(cert);
  return out.length;
}
