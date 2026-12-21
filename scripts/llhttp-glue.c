// The one piece of C beside llhttp's own: the settings table that hands each of the parser's callbacks to JavaScript,
// and a parser allocated with it. llhttp ships such a table for WebAssembly without the chunk extension and chunk
// callbacks Node's binding counts header bytes with, so this one has the set Node's src/node_http_parser.cc has.
#include <stdlib.h>
#include "llhttp.h"

#define IMPORTED(name) __attribute__((import_module("env"), import_name(#name))) extern int js_##name
#define NOTIFY(name)                    \
  IMPORTED(name)(llhttp_t* parser);     \
  static int name(llhttp_t* parser) { return js_##name(parser); }
#define DATA(name)                                                    \
  IMPORTED(name)(llhttp_t* parser, const char* at, size_t length);    \
  static int name(llhttp_t* parser, const char* at, size_t length) { return js_##name(parser, at, length); }

NOTIFY(on_message_begin)
DATA(on_url)
DATA(on_status)
DATA(on_header_field)
DATA(on_header_value)
DATA(on_chunk_extension)
NOTIFY(on_headers_complete)
DATA(on_body)
NOTIFY(on_message_complete)
NOTIFY(on_chunk_header)
NOTIFY(on_chunk_complete)

static const llhttp_settings_t settings = {
  .on_message_begin = on_message_begin,
  .on_url = on_url,
  .on_status = on_status,
  .on_header_field = on_header_field,
  .on_header_value = on_header_value,
  .on_chunk_extension_name = on_chunk_extension,
  .on_chunk_extension_value = on_chunk_extension,
  .on_headers_complete = on_headers_complete,
  .on_body = on_body,
  .on_message_complete = on_message_complete,
  .on_chunk_header = on_chunk_header,
  .on_chunk_complete = on_chunk_complete,
};

llhttp_t* orivon_parser_new(void) { return calloc(1, sizeof(llhttp_t)); }

void orivon_parser_init(llhttp_t* parser, int type) { llhttp_init(parser, (llhttp_type_t) type, &settings); }
