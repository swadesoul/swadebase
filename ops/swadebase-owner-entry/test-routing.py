import http.client
cases=[
 ('www.swadebase.cloud','GET','/',302),('www.swadebase.cloud','HEAD','/console/',302),
 ('www.swadebase.cloud','GET','/adapters/auth/start?next=%2Fadapters%2Fmail-center',302),
 ('www.swadebase.cloud','GET','/adapters/login?forgot=1',302),
 ('www.swadebase.cloud','GET','/rea/',302),('www.swadebase.cloud','GET','/studio/',302),
 ('swadebase.cloud','GET','/adapters/auth/start',204),
 ('www.swadebase.cloud','GET','/auth/v1/callback?state=fixture',204),
 ('www.swadebase.cloud','GET','/adapters/auth/callback?state=fixture',204),
 ('www.swadebase.cloud','POST','/adapters/login',204),
 ('www.swadebase.cloud','GET','/console/api/records',204),
 ('www.swadebase.cloud','GET','/adapters/auth/me',204),
 ('other.example','GET','/adapters/login',204)]
for host,method,path,status in cases:
 c=http.client.HTTPConnection('127.0.0.1',18996,timeout=2)
 c.request(method,path,headers={'Host':host}); r=c.getresponse()
 assert r.status==status,(host,path,r.status)
 if status==302: assert r.getheader('Location')=='https://swadebase.cloud'+path
 assert r.getheader('Set-Cookie') is None
 c.close()
print(f'{len(cases)} isolated Nginx routing assertions passed')
