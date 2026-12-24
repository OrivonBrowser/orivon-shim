// `port_addr_list` as a program reads it: how much room it gave, then each address with its prefix.

#include <arpa/inet.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wasi/api_wasix.h>

int main(int argc, char **argv) {
  __wasi_addr_cidr_t list[8];
  __wasi_size_t count = argc > 1 ? (__wasi_size_t)atoi(argv[1]) : 8;
  int answered = __wasi_port_addr_list(list, &count);
  printf("errno %d count %u\n", answered, (unsigned)count);
  if (answered != 0) return 0;
  for (unsigned i = 0; i < count; i++) {
    char text[64];
    if (list[i].tag == __WASI_ADDRESS_FAMILY_INET4) {
      inet_ntop(AF_INET, &list[i].u.inet4.addr, text, sizeof text);
      printf("v4 %s/%u\n", text, list[i].u.inet4.prefix);
    } else {
      inet_ntop(AF_INET6, &list[i].u.inet6.addr, text, sizeof text);
      printf("v6 %s/%u\n", text, list[i].u.inet6.prefix);
    }
  }
  return 0;
}
