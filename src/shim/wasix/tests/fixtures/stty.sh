# What tests/linux-stty.test.ts runs in a terminal; stty.expected.txt is what GNU stty 9.4 answered to it in one of Linux.
exec 2>&1
echo '$ stty -a'; stty '-a'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty raw'; stty 'raw'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty sane'; stty 'sane'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty rows 50 columns 200'; stty 'rows' '50' 'columns' '200'; echo $?
echo '$ stty -a'; stty '-a'; echo $?
echo '$ stty size'; stty 'size'; echo $?
echo '$ stty -echo bogus'; stty '-echo' 'bogus'; echo $?
echo '$ stty intr ^Q'; stty 'intr' '^Q'; echo $?
echo '$ stty -raw'; stty '-raw'; echo $?
echo '$ stty intr undef min 5 -icanon'; stty 'intr' 'undef' 'min' '5' '-icanon'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty -g'; stty '-g'; echo $?
echo '$ stty rows'; stty 'rows'; echo $?
echo '$ stty rows x'; stty 'rows' 'x'; echo $?
echo '$ stty rows 33 cols 77'; stty 'rows' '33' 'cols' '77'; echo $?
echo '$ stty size'; stty 'size'; echo $?
echo '$ stty cbreak'; stty 'cbreak'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty -cbreak'; stty '-cbreak'; echo $?
echo '$ stty ek'; stty 'ek'; echo $?
echo '$ stty speed'; stty 'speed'; echo $?
echo '$ stty 9600'; stty '9600'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty -a -g'; stty '-a' '-g'; echo $?
echo '$ stty nl'; stty 'nl'; echo $?
echo '$ stty -a'; stty '-a'; echo $?
echo '$ stty -nl'; stty '-nl'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty cooked'; stty 'cooked'; echo $?
echo '$ stty -a'; stty '-a'; echo $?
echo '$ stty -cooked'; stty '-cooked'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty sane evenp'; stty 'sane' 'evenp'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty -evenp'; stty '-evenp'; echo $?
echo '$ stty 500:5:bf:8a3b:3:1c:7f:15:4:0:1:0:11:13:1a:0:12:f:17:16:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0'; stty '500:5:bf:8a3b:3:1c:7f:15:4:0:1:0:11:13:1a:0:12:f:17:16:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0:0'; echo $?
echo '$ stty -g'; stty '-g'; echo $?
echo '$ stty 500:5'; stty '500:5'; echo $?
echo '$ stty -F /nothing'; stty '-F' '/nothing'; echo $?
echo '$ stty -a size'; stty '-a' 'size'; echo $?
echo '$ stty time 300'; stty 'time' '300'; echo $?
echo '$ stty eof x eol M erase 8 kill ^?'; stty 'eof' 'x' 'eol' 'M' 'erase' '8' 'kill' '^?'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty dec'; stty 'dec'; echo $?
echo '$ stty -a'; stty '-a'; echo $?
echo '$ stty crt'; stty 'crt'; echo $?
echo '$ stty pass8'; stty 'pass8'; echo $?
echo '$ stty -pass8'; stty '-pass8'; echo $?
echo '$ stty -a'; stty '-a'; echo $?
echo '$ stty ispeed 77'; stty 'ispeed' '77'; echo $?
echo '$ stty -sane'; stty '-sane'; echo $?
echo '$ stty litout'; stty 'litout'; echo $?
echo '$ stty -a'; stty '-a'; echo $?
echo '$ stty -tabs'; stty '-tabs'; echo $?
echo '$ stty '; stty ; echo $?
echo '$ stty '; stty ; echo $?
