#!/usr/bin/perl
# FPVGate Lap Timer - tiny static web server for macOS (Perl ships with macOS).
# Serves the "web" folder on 127.0.0.1 only. Usage: perl server.pl <root> <port>
use strict;
use warnings;
use IO::Socket::INET;
use IO::Select;
use File::Spec;
use Cwd qw(abs_path);

my ($root, $port) = @ARGV;
$root = abs_path($root) or die "web folder not found\n";
$port ||= 8765;

my %types = (
  html => 'text/html; charset=utf-8', js => 'text/javascript; charset=utf-8', mjs => 'text/javascript; charset=utf-8',
  css => 'text/css; charset=utf-8', json => 'application/json', svg => 'image/svg+xml', png => 'image/png',
  ico => 'image/x-icon', woff2 => 'font/woff2', txt => 'text/plain; charset=utf-8', xml => 'text/xml',
);

my $server = IO::Socket::INET->new(LocalAddr => '127.0.0.1', LocalPort => $port, Proto => 'tcp', Listen => 16, ReuseAddr => 1)
  or exit 2;   # port busy: the starter just opens the browser
$SIG{PIPE} = 'IGNORE';
$SIG{CHLD} = 'IGNORE';   # one child per connection, reaped automatically
$| = 1;
# "Quit" in the timer: a child answers the request, then tells us to stop (exit code 3).
$SIG{USR1} = sub { exit 3 };
print "READY\n";

sub respond {
  my ($c, $code, $status, $type, $body, $extra) = @_;
  $body //= ''; $extra //= '';
  print $c "HTTP/1.1 $code $status\r\nContent-Type: $type\r\nContent-Length: " . length($body)
      . "\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: SAMEORIGIN"
    . "\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n$extra\r\n";
  print $c $body;
}

while (1) {
  my $c = $server->accept or next;
  my $pid = fork;
  if (!defined $pid) { close $c; next; }
  if ($pid) { close $c; next; }          # parent: back to accepting
  close $server;
  handle($c);
  exit 0;
}

sub handle {
  my ($c) = @_;
  binmode $c;
  # Browsers open spare connections that never send anything: don't wait on them.
  if (!IO::Select->new($c)->can_read(3)) { close $c; return; }
  my $line = <$c>;
  if (!defined $line) { close $c; return; }
  my ($host, $origin, $quit) = ('', '', 0);
  my $n = 0;
  while (my $h = <$c>) {
    last if $h =~ /^\r?\n$/ || ++$n > 100;
    $host = lc $1 if $h =~ /^Host:\s*(\S+)\s*$/i;
    $origin = lc $1 if $h =~ /^Origin:\s*(\S+)\s*$/i;
    $quit = 1 if $h =~ /^X-Timer-Quit:\s*1\s*$/i;
  }
  my ($method, $target) = split / /, $line;
  $target //= '/';
  (my $path = $target) =~ s/\?.*//s;
  $path =~ s/%([0-9A-Fa-f]{2})/chr(hex $1)/ge;

  # Only requests addressed to this computer by name (protects against DNS rebinding).
  if ($host ne "localhost:$port" && $host ne "127.0.0.1:$port") { respond($c, 403, 'Forbidden', 'text/plain'); close $c; return; }
  # Quit: only from the timer page itself (a custom header can't be sent cross-site without
  # a preflight, which this server refuses).
  if (($method // '') eq 'POST' && $path eq '/__quit') {
    if (!$quit || ($origin ne '' && $origin ne "http://$host")) { respond($c, 403, 'Forbidden', 'text/plain'); close $c; return; }
    respond($c, 200, 'OK', 'text/plain', 'bye');
    close $c;
    kill 'USR1', getppid();
    return;
  }
  if (($method // '') ne 'GET' && ($method // '') ne 'HEAD') { respond($c, 405, 'Method Not Allowed', 'text/plain'); close $c; return; }
  if ($path =~ /\.\.|[\x00-\x1f]/) { respond($c, 403, 'Forbidden', 'text/plain'); close $c; return; }

  my $full = File::Spec->catfile($root, $path);
  if (-d $full) {
    if ($path !~ m{/$}) { respond($c, 301, 'Moved Permanently', 'text/plain', '', "Location: $path/" . ($target =~ /(\?.*)$/s ? $1 : "") . "\r\n"); close $c; return; }
    $full = File::Spec->catfile($full, 'index.html');
  }
  if (!-f $full || !open(my $fh, '<:raw', $full)) { respond($c, 404, 'Not Found', 'text/plain', 'Not found'); close $c; return; }
  else {
    local $/; my $body = <$fh>; close $fh;
    my ($ext) = $full =~ /\.([^.\/]+)$/;
    my $type = $types{lc($ext // '')} // 'application/octet-stream';
    respond($c, 200, 'OK', $type, $method eq 'HEAD' ? '' : $body);
  }
  close $c;
}
