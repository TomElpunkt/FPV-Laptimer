#!/usr/bin/perl
# FPVGate Lap Timer - tiny static web server for macOS (Perl ships with macOS).
# Serves the "web" folder on 127.0.0.1 only. Usage: perl server.pl <root> <port>
# Live view (switched on in the timer): a second, read-only listener on <port>+100
# for the local network. It serves the live page and the current times, nothing else.
use strict;
use warnings;
use IO::Socket::INET;
use IO::Select;
use File::Spec;
use File::Temp qw(tempdir);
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

# The live view's state: a child writes it here, the live listener reads it. The
# file's presence is the switch: there while the live view is on.
my $live_port = $port + 100;
my $live_dir = tempdir('racetimer-XXXXXX', TMPDIR => 1, CLEANUP => 1);
my $live_file = "$live_dir/state.json";
my $live_busy = "$live_dir/port-busy";
my $live;   # the LAN listener, while the live view is on

sub respond {
  my ($c, $code, $status, $type, $body, $extra) = @_;
  $body //= ''; $extra //= '';
  print $c "HTTP/1.1 $code $status\r\nContent-Type: $type\r\nContent-Length: " . length($body)
      . "\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\nX-Frame-Options: SAMEORIGIN"
    . "\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n$extra\r\n";
  print $c $body;
}

while (1) {
  if (-e $live_file) {
    if (!$live) {
      $live = IO::Socket::INET->new(LocalAddr => '0.0.0.0', LocalPort => $live_port, Proto => 'tcp', Listen => 32, ReuseAddr => 1);
      if ($live) { unlink $live_busy; } elsif (open my $f, '>', $live_busy) { close $f; }
    }
  } elsif ($live) { close $live; undef $live; }
  my $sel = IO::Select->new($server);
  $sel->add($live) if $live;
  for my $listener ($sel->can_read(0.5)) {
    my $c = $listener->accept or next;
    my $public = $live && $listener == $live;
    my $pid = fork;
    if (!defined $pid) { close $c; next; }
    if ($pid) { close $c; next; }          # parent: back to accepting
    close $server;
    close $live if $live;
    if ($public) { handle_live($c); } else { handle($c); }
    exit 0;
  }
}

# This computer's addresses in the local network. The travel router's usual range first.
sub lan_ips {
  local $SIG{CHLD} = 'DEFAULT';
  my @ips = grep { !/^(127\.|169\.254\.)/ } (`/sbin/ifconfig` =~ /\binet (\d+\.\d+\.\d+\.\d+)/g);
  return sort { ($b =~ /^192\.168\.8\./ ? 1 : 0) <=> ($a =~ /^192\.168\.8\./ ? 1 : 0) } @ips;
}

# A lap announcement as a sound file, spoken by this Mac: the phones only play it
# (an iPhone's own speech output silences the rest of the page's sound). The text
# is built here from numbers only; nothing from the request reaches it otherwise.
sub say_wav {
  my ($query) = @_;
  my ($lang, $n, $t, $best) = $query =~ /^l=(de|en)&n=(\d{1,3})&t=(\d{1,7})&b=([01])$/ or return;
  my $de = $lang eq 'de';
  my $time = sprintf '%.2f', $t / 100;
  $time =~ tr/./,/ if $de;
  my $text = !$n ? ($de ? 'Ansage an' : 'Voice on')
    : ($de ? "Runde $n, $time" : "Lap $n, $time") . (!$best ? '' : $de ? ', Bestzeit' : ', best');
  my $file = "$live_dir/say-$lang-$n-$t-$best.wav";
  if (!-s $file) {
    local $SIG{CHLD} = 'DEFAULT';
    my $tmp = "$live_dir/$$.wav";
    my @out = ('-o', $tmp, '--data-format=LEI16@22050', '--', $text);
    # the usual voice of the language; a Mac without it speaks with its default one
    system('/usr/bin/say', '-v', $de ? 'Anna' : 'Karen', @out) == 0 or system('/usr/bin/say', @out) == 0 or return;
    rename $tmp, $file;
  }
  return $file;
}

# The local network: read-only, three fixed addresses, no file lookup from the request.
sub handle_live {
  my ($c) = @_;
  binmode $c;
  alarm 10;   # a phone that stalls doesn't keep a process
  if (!IO::Select->new($c)->can_read(3)) { close $c; return; }
  my $line = <$c>;
  if (!defined $line) { close $c; return; }
  my $n = 0;
  while (my $h = <$c>) { last if $h =~ /^\r?\n$/ || ++$n > 100; }
  my ($method, $target) = split / /, $line;
  my ($path, $query) = split /\?/, $target // '/', 2;
  my ($file, $type);
  if (($method // '') ne 'GET') { respond($c, 405, 'Method Not Allowed', 'text/plain'); close $c; return; }
  if ($path eq '/') { $file = "$root/live/index.html"; $type = $types{html}; }
  elsif ($path eq '/state') { $file = $live_file; $type = $types{json}; }
  elsif ($path eq '/say') { $file = say_wav($query // ''); $type = 'audio/wav'; }
  if (!$file || !open(my $fh, '<:raw', $file)) { respond($c, 404, 'Not Found', 'text/plain', 'Not found'); }
  else { local $/; my $body = <$fh>; close $fh; respond($c, 200, 'OK', $type, $body); }
  close $c;
}

sub handle {
  my ($c) = @_;
  binmode $c;
  # Browsers open spare connections that never send anything: don't wait on them.
  if (!IO::Select->new($c)->can_read(3)) { close $c; return; }
  my $line = <$c>;
  if (!defined $line) { close $c; return; }
  my ($host, $origin, $quit, $live_head, $length) = ('', '', 0, '', 0);
  my $n = 0;
  while (my $h = <$c>) {
    last if $h =~ /^\r?\n$/ || ++$n > 100;
    $host = lc $1 if $h =~ /^Host:\s*(\S+)\s*$/i;
    $origin = lc $1 if $h =~ /^Origin:\s*(\S+)\s*$/i;
    $quit = 1 if $h =~ /^X-Timer-Quit:\s*1\s*$/i;
    $live_head = $1 if $h =~ /^X-Timer-Live:\s*([01])\s*$/i;
    $length = $1 if $h =~ /^Content-Length:\s*(\d{1,7})\s*$/i;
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
  # Live view: the timer page sends the current times (1) or switches it off (0).
  if (($method // '') eq 'POST' && $path eq '/__live') {
    if ($live_head eq '' || ($origin ne '' && $origin ne "http://$host") || $length > 262144) { respond($c, 403, 'Forbidden', 'text/plain'); close $c; return; }
    my $body = '';
    while (length($body) < $length) { last unless read($c, $body, $length - length($body), length($body)); }
    if ($live_head eq '0') { unlink $live_file; respond($c, 200, 'OK', $types{json}, '{}'); close $c; return; }
    if (length($body) == $length && open(my $f, '>:raw', "$live_file.$$")) { print $f $body; close $f; rename "$live_file.$$", $live_file; }
    my $ips = join ',', map { qq("$_") } lan_ips();
    my $busy = -e $live_busy ? 'true' : 'false';
    respond($c, 200, 'OK', $types{json}, qq({"port":$live_port,"ips":[$ips],"busy":$busy}));
    close $c;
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
