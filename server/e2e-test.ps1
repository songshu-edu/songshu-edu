$ErrorActionPreference = 'Stop'
$base = 'http://127.0.0.1:8080'
$H = @{}

function Post($url, $obj, $token) {
  $headers = @{}
  if ($token) { $headers['Authorization'] = "Bearer $token" }
  $body = $obj | ConvertTo-Json -Depth 8 -Compress
  return Invoke-RestMethod -Uri "$base$url" -Method Post -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($body)) -Headers $headers
}
function Get2($url, $token) {
  $headers = @{}
  if ($token) { $headers['Authorization'] = "Bearer $token" }
  return Invoke-RestMethod -Uri "$base$url" -Headers $headers
}

Write-Output '== 1 老师注册 =='
try {
  $reg = Post '/api/t/register' @{ account = 'demo_teacher'; password = 'demo123456'; name = '张老师' }
  Write-Output ("register ok, teacherId=" + $reg.data.teacherId)
} catch {
  Write-Output 'register exists, go login'
}
$login = Post '/api/t/login' @{ account = 'demo_teacher'; password = 'demo123456' }
$tt = $login.data.token
Write-Output ("login ok, name=" + $login.data.name)

Write-Output '== 2 建班 =='
$cls = Post '/api/t/class' @{ name = '三年级一班'; grade = '三年级' } $tt
$code = $cls.data.code
Write-Output ("class code = " + $code)

Write-Output '== 3 布置作业(看词选义 5 题) =='
$asg = Post '/api/t/assign' @{ classCode = $code; title = 'U1 看词选义'; vol = '3a'; type = 'zh'; count = 5 } $tt
$aid = $asg.data.assignmentId
Write-Output ("assignmentId=" + $aid + " count=" + $asg.data.count)

Write-Output '== 4 学生加入 =='
$join = Post '/api/s/join' @{ classCode = $code; name = '小明' }
$st = $join.data.token
Write-Output ("studentId=" + $join.data.studentId + " class=" + $join.data.className)

Write-Output '== 5 学生看作业列表 =='
$todo = Get2 '/api/s/todo' $st
Write-Output ("todo count=" + $todo.data.Count + " first=" + $todo.data[0].title + " done=" + $todo.data[0].done)

Write-Output '== 6 取题目 =='
$paper = Get2 "/api/s/paper/$aid" $st
$items = $paper.data.items
Write-Output ("paper items=" + $items.Count)
Write-Output ("Q1: " + $items[0].lemma + " 选项=" + (($items[0].options | ForEach-Object { $_.meaning }) -join ' / '))

Write-Output '== 7 交卷(全对) =='
$ans = @()
foreach ($it in $items) {
  $ans += @{ idx = $it.idx; value = $it.meaning }
}
$sub = Post '/api/s/submit' @{ assignmentId = $aid; answers = $ans; durationMs = 42000 } $st
Write-Output ("score=" + $sub.data.score + "/" + $sub.data.total)

Write-Output '== 8 重复交卷应被拒 =='
try {
  Post '/api/s/submit' @{ assignmentId = $aid; answers = $ans } $st | Out-Null
  Write-Output 'BUG: 重复交卷竟然成功'
} catch {
  Write-Output 'ok, 第二次交卷被拒绝'
}

Write-Output '== 9 老师看成绩 =='
$stats = Get2 "/api/t/stats?assignmentId=$aid" $tt
Write-Output ("submitted=" + $stats.data.submitted + "/" + $stats.data.students + " avg=" + $stats.data.avg + " max=" + $stats.data.max)
$stats.data.rows | ForEach-Object { Write-Output ("  " + $_.name + " -> " + $_.score + "/" + $_.total) }

Write-Output '== 10 另一种题型(听写拼词) =='
$asg2 = Post '/api/t/assign' @{ classCode = $code; title = 'U1 听写'; vol = '3a'; type = 'spell'; count = 3 } $tt
$aid2 = $asg2.data.assignmentId
$p2 = Get2 "/api/s/paper/$aid2" $st
$ans2 = @()
foreach ($it in $p2.data.items) { $ans2 += @{ idx = $it.idx; value = $it.lemma.ToUpper() } }
$sub2 = Post '/api/s/submit' @{ assignmentId = $aid2; answers = $ans2 } $st
Write-Output ("spell score(大小写不敏感测试)=" + $sub2.data.score + "/" + $sub2.data.total)

Write-Output '== DONE =='
