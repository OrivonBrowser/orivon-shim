// What the names part of the C library asks of the host: a syslog line nobody listens for, and the host's resolver behind
// the DNS calls.
#include <syslog.h>
#include <resolv.h>
#include <arpa/nameser.h>
#include <arpa/inet.h>
#include <netdb.h>
#include <stdio.h>

int main(void) {
  openlog("tag", 0, LOG_USER);
  syslog(LOG_WARNING, "low on %s", "space");
  syslog(LOG_INFO, "started");
  closelog();

  unsigned char answer[512];
  ns_msg message;
  ns_rr record;
  char text[64];
  int length = res_query("localhost", ns_c_in, ns_t_a, answer, sizeof answer);
  if (length < 0 || ns_initparse(answer, length, &message) || ns_parserr(&message, ns_s_an, 0, &record)) {
    printf("localhost: none %d\n", h_errno);
  } else {
    printf("localhost: %s\n", inet_ntop(AF_INET, ns_rr_rdata(record), text, sizeof text));
  }
  length = res_query("localhost", ns_c_in, ns_t_mx, answer, sizeof answer);
  printf("mail server: %d %d\n", length, h_errno == NO_DATA);
  return 0;
}
