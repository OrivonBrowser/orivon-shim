// The calls that belong to the machine: `port` calls every port_* and proc_snapshot, `clock` sets clocks and reads them.
// Each line is what `wasmer run --net` prints too (preview1.test.ts holds the expected text).
#include <stdio.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>
#include <wasi/api_wasix.h>

#define SHOW(name, call) printf("%s %d\n", name, (int)(call))

static int port(void) {
  __wasi_hardware_address_t mac;
  memset(&mac, 0xee, sizeof mac);
  __wasi_addr_cidr_t cidr;
  __wasi_addr_t ip;
  memset(&cidr, 0, sizeof cidr);
  memset(&ip, 0, sizeof ip);
  cidr.tag = 1;
  ip.tag = 1;
  __wasi_option_timestamp_t none = {0}, odd = {9};
  SHOW("bridge", __wasi_port_bridge("net", "token", __WASI_STREAM_SECURITY_UNENCRYPTED));
  SHOW("bridge_security", __wasi_port_bridge("net", "token", 99));
  SHOW("unbridge", __wasi_port_unbridge());
  SHOW("dhcp", __wasi_port_dhcp_acquire());
  SHOW("mac", __wasi_port_mac(&mac));
  printf("mac_untouched %d\n", mac.n0 == 0xee && mac.h2 == 0xee);
  SHOW("addr_add", __wasi_port_addr_add(&cidr));
  cidr.tag = 0;
  SHOW("addr_add_unspec", __wasi_port_addr_add(&cidr));
  cidr.tag = 9;
  SHOW("addr_add_tag", __wasi_port_addr_add(&cidr));
  cidr.tag = 1;
  SHOW("addr_remove", __wasi_port_addr_remove(&ip));
  ip.tag = 9;
  SHOW("addr_remove_tag", __wasi_port_addr_remove(&ip));
  ip.tag = 1;
  SHOW("addr_clear", __wasi_port_addr_clear());
  __wasi_addr_cidr_t addresses[4];
  memset(addresses, 0xee, sizeof addresses);
  __wasi_size_t count = 4;
  SHOW("addr_list", __wasi_port_addr_list(addresses, &count));
  printf("addr_list_untouched %d\n", count == 4 && addresses[0].tag == 0xee);
  SHOW("gateway_set", __wasi_port_gateway_set(&ip));
  SHOW("route_add", __wasi_port_route_add(&cidr, &ip, &none, &none));
  SHOW("route_add_time", __wasi_port_route_add(&cidr, &ip, &odd, &none));
  SHOW("route_remove", __wasi_port_route_remove(&ip));
  SHOW("route_clear", __wasi_port_route_clear());
  __wasi_route_t routes[2];
  count = 2;
  SHOW("route_list", __wasi_port_route_list(routes, &count));
  SHOW("mac_pointer", __wasi_port_mac((__wasi_hardware_address_t *)0x7fffffff));
  SHOW("snapshot", __wasi_proc_snapshot());
  return 0;
}

static int clocks(void) {
  struct timespec ts = {1000, 0};
  struct timeval tv;
  SHOW("settime", clock_settime(CLOCK_REALTIME, &ts));
  clock_gettime(CLOCK_REALTIME, &ts);
  gettimeofday(&tv, 0);
  printf("realtime %lld %lld %lld\n", (long long)ts.tv_sec, (long long)tv.tv_sec, (long long)time(0));
  SHOW("set_monotonic", __wasi_clock_time_set(__WASI_CLOCKID_MONOTONIC, 5000000000000ull));
  clock_gettime(CLOCK_MONOTONIC, &ts);
  printf("monotonic %lld\n", (long long)ts.tv_sec);
  SHOW("set_cpu", __wasi_clock_time_set(__WASI_CLOCKID_PROCESS_CPUTIME_ID, 7000000000ull));
  __wasi_timestamp_t cpu = 0;
  __wasi_clock_time_get(__WASI_CLOCKID_PROCESS_CPUTIME_ID, 1, &cpu);
  printf("cpu %llu\n", (unsigned long long)(cpu / 1000000000ull));
  SHOW("set_unknown", __wasi_clock_time_set(9, 1));
  // The machine's clock is not set: a second clock still counts.
  usleep(30000);
  clock_gettime(CLOCK_REALTIME, &ts);
  printf("still_counting %d\n", ts.tv_sec >= 1000 && ts.tv_sec < 1005);
  return 0;
}

int main(int argc, char **argv) {
  if (argc > 1 && strcmp(argv[1], "port") == 0) return port();
  if (argc > 1 && strcmp(argv[1], "clock") == 0) return clocks();
  return 64;
}
