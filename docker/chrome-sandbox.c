/* The helper Chrome's sandbox starts through, in place of Google's own chrome-sandbox.
 *
 * Chrome shuts a page in twice: out of the file system and into namespaces of its own (by this helper), and then
 * behind a filter that refuses most system calls: no opening files, no connections, no looking at other programs
 * (by Chrome itself). Google's helper needs new namespaces, which Docker refuses a container unless it is told
 * otherwise, and without a helper Chrome only starts with no sandbox at all. This one does what Docker allows: an empty
 * root folder, and Chrome's filter then goes on as ever. Where namespaces are allowed Chrome uses those and never
 * calls this.
 *
 * Installed setuid root (the Dockerfile): chroot() needs it. It only ever changes to an empty folder, and is back to
 * being the user who called it before it starts anything.
 *
 * What Chrome expects of it is Chromium's sandbox/linux/suid (the client's side): one byte each way on SBX_D.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

static void die(const char *what) { fprintf(stderr, "chrome-sandbox: %s: %s\n", what, strerror(errno)); _exit(1); }

/* An empty folder that goes with the process it belongs to: nothing can be made or opened in it afterwards. */
static int empty_root(void) {
  struct rlimit none = {0, 0};
  if (setrlimit(RLIMIT_NOFILE, &none)) return -1;
  return chroot("/proc/self/fdinfo") || chdir("/") ? -1 : 0;
}

static void drop_root(void) {
  uid_t u = getuid(); gid_t g = getgid();
  if (prctl(PR_SET_DUMPABLE, 0, 0, 0, 0)) die("dumpable");
  if (setresgid(g, g, g) || setresuid(u, u, u)) die("dropping root");
  if (u != 0 && (setuid(0) == 0 || geteuid() == 0)) die("still root");
}

/* Shares this process's root folder (CLONE_FS), and moves it when Chrome says it has opened all it needs. */
static void start_helper(void) {
  int sv[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv)) die("socketpair");
  pid_t pid = syscall(SYS_clone, CLONE_FS | SIGCHLD, 0, 0, 0, 0);
  if (pid < 0) die("clone");
  if (pid == 0) {
    char c = 0;
    close(sv[1]);
    ssize_t n;
    while ((n = read(sv[0], &c, 1)) < 0 && errno == EINTR) {}
    if (n != 1 || c != 'C') _exit(n == 0 ? 0 : 1); /* (Chrome went away, or said something else) */
    if (empty_root()) die("chroot");
    while ((n = write(sv[0], "O", 1)) < 0 && errno == EINTR) {}
    _exit(n == 1 ? 0 : 1);
  }
  close(sv[0]);
  char num[16];
  snprintf(num, sizeof num, "%d", sv[1]); setenv("SBX_D", num, 1);
  snprintf(num, sizeof num, "%ld", (long)pid); setenv("SBX_HELPER_PID", num, 1);
  setenv("SBX_CHROME_API_PRV", "1", 1);
  unsetenv("SBX_PID_NS"); unsetenv("SBX_NET_NS");
}

/* Can it do its work here? (lib/browser.js asks before Browser is offered.) */
static int check(void) {
  pid_t pid = fork();
  if (pid < 0) return 1;
  if (pid == 0) _exit(geteuid() == 0 && empty_root() == 0 && access("/proc", F_OK) != 0 ? 0 : 1);
  int st;
  return waitpid(pid, &st, 0) == pid && WIFEXITED(st) && WEXITSTATUS(st) == 0 ? 0 : 1;
}

int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "--get-api")) { puts("1"); return 0; }
  if (argc == 2 && !strcmp(argv[1], "--check")) return check();
  if (argc == 4 && !strcmp(argv[1], "--adjust-oom-score")) return 0; /* (which tab goes first when memory runs out: left as it is) */
  if (argc < 2 || argv[1][0] != '/') { fprintf(stderr, "chrome-sandbox: Chrome starts this itself.\n"); return 1; }
  if (geteuid() != 0) { errno = EPERM; die("not setuid root"); }
  start_helper();
  drop_root();
  execv(argv[1], argv + 1);
  die("exec");
}
