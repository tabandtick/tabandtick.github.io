# Hides keys and passwords in a build's log, which anyone can read:
#   some build 2>&1 | perl hide-keys.pl
# eas-cli keeps what the apps are signed with out of it: this is in case it doesn't.
use strict;
use warnings;

$| = 1; # each line at once
my $key = 0; # how many of the lines to come may be the rest of a private key
while (<STDIN>) {
  if ($key) {
    $key = /-----END / ? 0 : $key - 1;
    next;
  }
  $key = 100 if /-----BEGIN [A-Z ]*PRIVATE KEY/ && !/-----END /;
  s{-----BEGIN [A-Z ]*PRIVATE KEY.*?(?:-----END [A-Z ]*-----|$)}{[hidden]}g;
  s{[A-Za-z0-9+/=]{60,}}{[hidden]}g; # a key, or a file, as letters and digits
  s{eyJ[\w-]+\.[\w-]+\.[\w-]+}{[hidden]}g; # a token
  s{((?:pass(?:word|phrase)|secret|token|private_?key|key_?p8)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)}{$1\[hidden]}gi;
  print;
}
