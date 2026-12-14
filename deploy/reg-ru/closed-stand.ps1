# Windows PowerShell 5.1. Run from an elevated console.
# .\closed-stand-windows.ps1 -PcLanIp 192.168.1.10 -PhoneIp 192.168.1.20
# Samsung: current Wi-Fi > Settings > View more > Proxy > Auto-config;
# PAC URL: http://<PcLanIp>:18765/proxy.pac . Save, then open the exact APK.
# At the end restore Samsung Wi-Fi Proxy to None.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$PcLanIp,
    [Parameter(Mandatory=$true)][string]$PhoneIp
)
$ErrorActionPreference = 'Stop'
$remoteBase64 = 'IyEvdXNyL2Jpbi9lbnYgYmFzaAojIFJvb3QsIG5vbi1UVFksIGZvcmVncm91bmQgU1NIIHNlc3Npb24uIE5vIHByb2R1Y3Rpb24gbXV0YXRpb25zLgpzZXQgLUVldW8gcGlwZWZhaWwKdW1hc2sgMDc3CltbICRFVUlEID09IDAgXV0gfHwgeyBlY2hvICdSb290IHJlcXVpcmVkJyA+JjI7IGV4aXQgMTsgfQpmb3IgdG9vbCBpbiBweXRob24zIGluc3RhbGwgc3lzdGVtZC1ydW4gc3lzdGVtY3RsIG5naW54IGN1cmwgc2hhMjU2c3VtIHRhciBvcGVuc3NsIGZsb2NrIHN0YXQ7IGRvIGNvbW1hbmQgLXYgIiR0b29sIiA+L2Rldi9udWxsOyBkb25lCm5naW54X2Jpbj0kKGNvbW1hbmQgLXYgbmdpbngpCltbICQoc3RhdCAtYyAldSAvZXRjL29rdGEtZGVzay9ydW50aW1lLmVudikgPT0gMCBdXQpbWyAkKHN0YXQgLWMgJWEgL2V0Yy9va3RhLWRlc2svcnVudGltZS5lbnYpID09IDYwMCBdXQojIEFuIGFkdmlzb3J5IGxvY2sgcHJldmVudHMgdHdvIGluc3RhbmNlcyBmcm9tIGNvbXBldGluZyBmb3IgdGhlIGRlZGljYXRlZCBwb3J0cy4KZXhlYyA5Pi9ydW4vb2t0YS1wcml2YXRlLXN0YW5kLmxvY2sKZmxvY2sgLW4gOSB8fCBleGl0IDEKcHl0aG9uMyAtSSAtIDw8J1BZJwppbXBvcnQgc29ja2V0CmZvciBwb3J0IGluICgxNDE4NiwxNDQ0Myk6CiBzPXNvY2tldC5zb2NrZXQoKTtzLmJpbmQoKCcxMjcuMC4wLjEnLHBvcnQpKTtzLmNsb3NlKCkKUFkKaWQ9Im9rdGEtcHJpdmF0ZS0kKG9wZW5zc2wgcmFuZCAtaGV4IDYpIgpiYXNlPSQobWt0ZW1wIC1kIC9zcnYvb2t0YS1kZXNrLWNhbmFyeS5YWFhYWFhYWCkKY2htb2QgNzU1ICIkYmFzZSIKYXBwPSIkYmFzZS9hcHAiCnN0YXRlPSIvdmFyL2xpYi8kaWQiCmNsZWFudXAoKSB7CiB0cmFwIC0gRVhJVCBIVVAgSU5UIFRFUk0gUElQRQogc3lzdGVtY3RsIHN0b3AgIiRpZC10bHMuc2VydmljZSIgIiRpZC5zZXJ2aWNlIiA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQogcm0gLXJmIC0tICIkYmFzZSIgIiRzdGF0ZSIgIi92YXIvbGliL3ByaXZhdGUvJGlkIgogc3lzdGVtY3RsIHN0b3AgIiRpZC1qYW5pdG9yLnRpbWVyIiA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQp9CnRyYXAgY2xlYW51cCBFWElUCnRyYXAgJ2V4aXQgMScgSFVQIElOVCBURVJNIFBJUEUKIyBSZWdpc3RlciBjbGVhbnVwIGJlZm9yZSBzdGFnaW5nIGZpbGVzIG9yIGNvcHlpbmcgYW55IHNlcnZpY2UgY29uZmlndXJhdGlvbi4Kc3lzdGVtZC1ydW4gLS1xdWlldCAtLXVuaXQ9IiRpZC1qYW5pdG9yIiAtLW9uLWFjdGl2ZT0zMW0gXAogL2Jpbi9iYXNoIC1jICdzeXN0ZW1jdGwgc3RvcCAiJDEtdGxzLnNlcnZpY2UiICIkMS5zZXJ2aWNlIjsgcm0gLXJmIC0tICIkMiIgIiQzIiAiL3Zhci9saWIvcHJpdmF0ZS8kMSInIGJhc2ggIiRpZCIgIiRiYXNlIiAiJHN0YXRlIgpub2RlX3NvdXJjZT0vc3J2L29rdGEtZGVzay9ub2RlCm5vZGVfc3RhbXA9L3Nydi9va3RhLWRlc2svbm9kZS5zaGEyNTYKZm9yIGZpbGUgaW4gIiRub2RlX3NvdXJjZSIgIiRub2RlX3N0YW1wIjsgZG8KIFtbIC1mICRmaWxlICYmICEgLUwgJGZpbGUgJiYgJChzdGF0IC1jICV1ICIkZmlsZSIpID09IDAgXV0KIFtbICQoKDgjJChzdGF0IC1jICVhICIkZmlsZSIpICYgOCMwMjIpKSA9PSAwIF1dCmRvbmUKbm9kZV9kaWdlc3Q9JCg8IiRub2RlX3N0YW1wIikKW1sgJG5vZGVfZGlnZXN0ID1+IF5bYS1mMC05XXs2NH0kIF1dCm5vZGVfYmluPSIkYmFzZS9ub2RlIgppbnN0YWxsIC1tIDA3NTUgIiRub2RlX3NvdXJjZSIgIiRub2RlX2JpbiIKcHJpbnRmICclcyAgJXNcbicgIiRub2RlX2RpZ2VzdCIgIiRub2RlX2JpbiIgfCBzaGEyNTZzdW0gLS1jaGVjayAtLXN0YXR1cwoiJG5vZGVfYmluIiAtZSAnaWYoTnVtYmVyKHByb2Nlc3MudmVyc2lvbnMubm9kZS5zcGxpdCgiLiIpWzBdKTwyNClwcm9jZXNzLmV4aXQoMSk7cmVxdWlyZSgibm9kZTpzcWxpdGUiKScgPi9kZXYvbnVsbCAyPiYxCiMgQWxsIGV4dHJhY3Rpb24gaXMgdmFsaWRhdGVkIGJlZm9yZSB3cml0aW5nOyBubyBzeW1saW5rcywgZGV2aWNlcyBvciB0cmF2ZXJzYWwuCnB5dGhvbjMgLUkgLSAiJGJhc2UiIDw8J1BZJwppbXBvcnQgaGFzaGxpYixpbyxwYXRobGliLHRhcmZpbGUsc3lzCnJvb3Q9cGF0aGxpYi5QYXRoKHN5cy5hcmd2WzFdKTtzcmM9cGF0aGxpYi5QYXRoKCcvc3J2L29rdGEtZGVzay11cGxvYWQvaW5jb21pbmcvY2FuZGlkYXRlLnRhcicpLnJlYWRfYnl0ZXMoKQphc3NlcnQgaGFzaGxpYi5zaGEyNTYoc3JjKS5oZXhkaWdlc3QoKT09J2EzM2E0OWZjZTkwNGJjYzk4NjY1NjgxNGRhZjIwNDkzNDFhMWE1ZmNmNmFlYTVkNjMyMWQ0MjBkYjMzZTdhYzcnCndpdGggdGFyZmlsZS5vcGVuKGZpbGVvYmo9aW8uQnl0ZXNJTyhzcmMpKSBhcyB0OgogZW50cmllcz1bbSBmb3IgbSBpbiB0LmdldG1lbWJlcnMoKSBpZiBtLm5hbWU9PSdPa3RhLURlc2stUkVHLVJVLXdlYjExNi50YXIuZ3onXQogYXNzZXJ0IGxlbihlbnRyaWVzKT09MSBhbmQgZW50cmllc1swXS5pc2ZpbGUoKQoga2l0PXQuZXh0cmFjdGZpbGUoZW50cmllc1swXSkucmVhZCgpCmFzc2VydCBoYXNobGliLnNoYTI1NihraXQpLmhleGRpZ2VzdCgpPT0nNWU1Y2ZiYWYzOTYyNzQ2YzU4ZDMwODA3MzEzZDc5MmE2MzhkOTAxNzYzYTYxZWZjODFmNmNhYjgyOTFhZDdmZScKYXBwPXJvb3QvJ2FwcCc7YXBwLm1rZGlyKG1vZGU9MG83NTUpCndpdGggdGFyZmlsZS5vcGVuKGZpbGVvYmo9aW8uQnl0ZXNJTyhraXQpLG1vZGU9J3I6Z3onKSBhcyB0Ogogc2Vlbj1zZXQoKQogZm9yIG0gaW4gdC5nZXRtZW1iZXJzKCk6CiAgcD1wYXRobGliLlB1cmVQb3NpeFBhdGgobS5uYW1lKQogIGFzc2VydCBub3QgcC5pc19hYnNvbHV0ZSgpIGFuZCAnLi4nIG5vdCBpbiBwLnBhcnRzIGFuZCAobS5pc2ZpbGUoKSBvciBtLmlzZGlyKCkpIGFuZCBtLm5hbWUgbm90IGluIHNlZW4KICBzZWVuLmFkZChtLm5hbWUpCiB0LmV4dHJhY3RhbGwoYXBwLGZpbHRlcj0nZGF0YScpCiMgRXhhY3QgdmVyaWZpZWQgd29ya2VyIGltcGxlbWVudHMgcHJvY2Vzcy5lbnYgRkNNIGZhbGxiYWNrLiBObyBzb3VyY2UgcGF0Y2hlcy4KYXNzZXJ0IGInZ2xvYmFsVGhpcy5wcm9jZXNzPy5lbnY/Lk9LVEFfRklSRUJBU0VfTUVTU0FHSU5HJyBpbiAoYXBwLydkaXN0L3NlcnZlci9pbmRleC5qcycpLnJlYWRfYnl0ZXMoKQojIENvcHkgb25seSB0aGUgbmFtZWQgc2luZ2xlLWxpbmUgc3lzdGVtZCBhc3NpZ25tZW50LiBOZXZlciBzb3VyY2UgcnVudGltZS5lbnYuCmxpbmVzPXBhdGhsaWIuUGF0aCgnL2V0Yy9va3RhLWRlc2svcnVudGltZS5lbnYnKS5yZWFkX3RleHQoKS5zcGxpdGxpbmVzKCkKc2VsZWN0ZWQ9W3ggZm9yIHggaW4gbGluZXMgaWYgeC5zdGFydHN3aXRoKCdPS1RBX0ZJUkVCQVNFX01FU1NBR0lORz0nKV0KYXNzZXJ0IGxlbihzZWxlY3RlZCk9PTEgYW5kIHNlbGVjdGVkWzBdLnN0cmlwKCkhPSdPS1RBX0ZJUkVCQVNFX01FU1NBR0lORz0nCnA9cm9vdC8nZmlyZWJhc2UuZW52JztwLndyaXRlX3RleHQoc2VsZWN0ZWRbMF0rJ1xuJyk7cC5jaG1vZCgwbzYwMCkKUFkKY2htb2QgLVIgYStyWCAiJGFwcCIKcmVjaXBpZW50PSJzdGFuZC1wZWVyLSQob3BlbnNzbCByYW5kIC1oZXggOClAZXhhbXBsZS5pbnZhbGlkIgpvd25lcj0ic3RhbmQtJChvcGVuc3NsIHJhbmQgLWhleCA4KUBleGFtcGxlLmludmFsaWQiCnBhc3N3b3JkPSQob3BlbnNzbCByYW5kIC1oZXggMjQpCiMgR2VuZXJhdGUgZW50aXJlbHkgbmV3IFdlYiBQdXNoIGtleXMsIHdpdGhvdXQgcmVhZGluZyBhbnkgcHJvZHVjdGlvbiBWQVBJRCBzZXR0aW5ncy4KIiRub2RlX2JpbiIgLS1pbnB1dC10eXBlPW1vZHVsZSAtID4gIiRiYXNlL3ZhcGlkLmVudiIgPDwnSlMnCmltcG9ydCB7Y3JlYXRlRUNESH0gZnJvbSAnbm9kZTpjcnlwdG8nOwpjb25zdCBrZXk9Y3JlYXRlRUNESCgncHJpbWUyNTZ2MScpO2tleS5nZW5lcmF0ZUtleXMoKTsKY29uc29sZS5sb2coJ09LVEFfUFVTSF9QVUJMSUNfS0VZPScra2V5LmdldFB1YmxpY0tleSgpLnRvU3RyaW5nKCdiYXNlNjR1cmwnKSk7CmNvbnNvbGUubG9nKCdPS1RBX1BVU0hfUFJJVkFURV9LRVk9JytrZXkuZ2V0UHJpdmF0ZUtleSgpLnRvU3RyaW5nKCdiYXNlNjR1cmwnKSk7CkpTCmNhdCA+ICIkYmFzZS9zdGFuZC5lbnYiIDw8RU9GCk9LVEFfUFVCTElDX09SSUdJTj1odHRwczovL2Rlc2sub2t0YWJyZXcucnUKUE9SVD0xNDE4NgpPS1RBX0RBVEFfRElSPSRzdGF0ZS9kYXRhClRFQU1fT1dORVJfRU1BSUw9JG93bmVyClNUQU5EX1BBU1NXT1JEPSRwYXNzd29yZApTVEFORF9QRUVSX0VNQUlMPSRyZWNpcGllbnQKU1RBTkRfTk9ERT0kbm9kZV9iaW4KRU9GCmNhdCAiJGJhc2UvZmlyZWJhc2UuZW52IiAiJGJhc2UvdmFwaWQuZW52IiA+PiAiJGJhc2Uvc3RhbmQuZW52IgpybSAtLSAiJGJhc2UvZmlyZWJhc2UuZW52IiAiJGJhc2UvdmFwaWQuZW52IgpjYXQgPiAiJGJhc2Uvc3RhcnQuc2giIDw8J1NIJwojIS9iaW4vYmFzaApzZXQgLWV1byBwaXBlZmFpbAp1bWFzayAwNzcKcHJpbnRmICclc1xuJyAiJFNUQU5EX1BBU1NXT1JEIiB8ICIkU1RBTkRfTk9ERSIgZGlzdC9yZWctcnUvZnJlc2gubWpzICIkT0tUQV9EQVRBX0RJUiIKIiRTVEFORF9OT0RFIiAtLWlucHV0LXR5cGU9bW9kdWxlIC0gPDwnSlMnCmltcG9ydCB7RGF0YWJhc2VTeW5jfSBmcm9tICdub2RlOnNxbGl0ZSc7CmltcG9ydCB7cmFuZG9tVVVJRH0gZnJvbSAnbm9kZTpjcnlwdG8nOwpjb25zdCBkYj1uZXcgRGF0YWJhc2VTeW5jKHByb2Nlc3MuZW52Lk9LVEFfREFUQV9ESVIrJy9kZXNrLnNxbGl0ZScpOwpkYi5leGVjKCdQUkFHTUEgZm9yZWlnbl9rZXlzPU9OOyBCRUdJTicpOwpjb25zdCBpZD0nbWFpbDonK3JhbmRvbVVVSUQoKSxlbWFpbD1wcm9jZXNzLmVudi5TVEFORF9QRUVSX0VNQUlMOwpjb25zdCBvd25lcj1kYi5wcmVwYXJlKCdTRUxFQ1QgcGFzc3dvcmRfaGFzaCBGUk9NIGxvY2FsX2FjY291bnRzIFdIRVJFIGVtYWlsPT8nKS5nZXQocHJvY2Vzcy5lbnYuVEVBTV9PV05FUl9FTUFJTCk7CmRiLnByZXBhcmUoIklOU0VSVCBJTlRPIG1lbWJlcnMoaWQsbmFtZSxyb2xlLGpvaW5lZF9hdCxob21lX2Zvcm1hdCxhY3RpdmVfZm9ybWF0LGR1YWxfYWNjZXNzLHJvbGVfY29uZmlybWVkKSBWQUxVRVMoPywn0KHRgtC10L3QtCDQsNC00YDQtdGB0LDRgicsJ21hbmFnZXInLD8sJ2JyZXcnLCdicmV3JywxLDEpIikucnVuKGlkLERhdGUubm93KCkpOwpkYi5wcmVwYXJlKCJJTlNFUlQgSU5UTyBzdGFmZl9yZWdpc3RyYXRpb24obWVtYmVyX2lkLGVtYWlsLGZ1bGxfbmFtZSxiaXJ0aF9kYXRlLGdlbmRlcixhcHByb3ZhbF9zdGF0dXMpIFZBTFVFUyg/LD8sJycsJycsJycsJ2FwcHJvdmVkJykiKS5ydW4oaWQsZW1haWwpOwpkYi5wcmVwYXJlKCdJTlNFUlQgSU5UTyBsb2NhbF9hY2NvdW50cyhtZW1iZXJfaWQsZW1haWwscGFzc3dvcmRfaGFzaCkgVkFMVUVTKD8sPyw/KScpLnJ1bihpZCxlbWFpbCxvd25lci5wYXNzd29yZF9oYXNoKTsKaWYoZGIucHJlcGFyZSgnUFJBR01BIGZvcmVpZ25fa2V5X2NoZWNrJykuYWxsKCkubGVuZ3RoKXRocm93IEVycm9yKCdTeW50aGV0aWMgcGVlciBGSyBjaGVjaycpOwpkYi5leGVjKCdDT01NSVQnKTtkYi5jbG9zZSgpOwpKUwp1bnNldCBTVEFORF9QQVNTV09SRAojIGZyZXNoLm1qcyBleGNsdXNpdmVseSBjcmVhdGVkIGFuZCBzZWVkZWQgVEhJUyBuZXcgZGF0YWJhc2UuIFRoaXMgbWFya2VyIGlzCiMgb25seSBhIHN0b3JhZ2Ugc2VsZWN0b3IgaW4gc2VydmVyLm1qczogJ2ZyZXNoJyBmb3JjZXMgcHJvZHVjdGlvbiBTMyBzZXR0aW5ncy4KIyBBIG5vbi1mcmVzaCwgbm9uLVMzIGZpeHR1cmUgdXNlcyB0aGUg0YjRgtCw0YLQvdGL0LkgbG9jYWxCdWNrZXQgaW1wbGVtZW50YXRpb24uCnByaW50ZiAnc3ludGhldGljLWxvY2FsXG4nID4gIiRPS1RBX0RBVEFfRElSL3Jlc3RvcmUtY29tcGxldGUiCmV4ZWMgIiRTVEFORF9OT0RFIiBkZXBsb3kvcmVnLXJ1L3NlcnZlci5tanMKU0gKY2htb2QgNzU1ICIkYmFzZS9zdGFydC5zaCIKIyBJbmRlcGVuZGVudCBuZ2lueCBwcm9jZXNzOiBuZXZlciBsb2FkcyAvZXRjL25naW54L25naW54LmNvbmYgb3IgcmVsb2FkcyBuZ2lueC4KY2F0ID4gIiRiYXNlL25naW54LmNvbmYiIDw8RU9GCnBpZCAkYmFzZS9uZ2lueC5waWQ7CmVycm9yX2xvZyBzdGRlcnIgY3JpdDsKd29ya2VyX3Byb2Nlc3NlcyAxOwpldmVudHMgeyB3b3JrZXJfY29ubmVjdGlvbnMgNjQ7IH0KaHR0cCB7CiBhY2Nlc3NfbG9nIG9mZjsKIGNsaWVudF9ib2R5X3RlbXBfcGF0aCAkYmFzZS9jbGllbnQtYm9keTsKIHByb3h5X3RlbXBfcGF0aCAkYmFzZS9wcm94eS10ZW1wOwogc2VydmVyIHsKICBsaXN0ZW4gMTI3LjAuMC4xOjE0NDQzIHNzbDsKICBzZXJ2ZXJfbmFtZSBkZXNrLm9rdGFicmV3LnJ1OwogIHNzbF9jZXJ0aWZpY2F0ZSAvZXRjL2xldHNlbmNyeXB0L2xpdmUvZGVzay5va3RhYnJldy5ydS9mdWxsY2hhaW4ucGVtOwogIHNzbF9jZXJ0aWZpY2F0ZV9rZXkgL2V0Yy9sZXRzZW5jcnlwdC9saXZlL2Rlc2sub2t0YWJyZXcucnUvcHJpdmtleS5wZW07CiAgY2xpZW50X21heF9ib2R5X3NpemUgOTZtOwogIGxvY2F0aW9uIC8gewogICBwcm94eV9wYXNzIGh0dHA6Ly8xMjcuMC4wLjE6MTQxODY7CiAgIHByb3h5X3NldF9oZWFkZXIgSG9zdCBcJGhvc3Q7CiAgIHByb3h5X3NldF9oZWFkZXIgWC1Pa3RhLVByb3h5LUlQIFwkcmVtb3RlX2FkZHI7CiAgIHByb3h5X2h0dHBfdmVyc2lvbiAxLjE7CiAgIHByb3h5X3NldF9oZWFkZXIgQ29ubmVjdGlvbiAiIjsKICAgcHJveHlfYnVmZmVyaW5nIG9mZjsKICAgcHJveHlfcmVhZF90aW1lb3V0IDEyMHM7CiAgfQogfQp9CkVPRgpta2RpciAiJGJhc2UvY2xpZW50LWJvZHkiICIkYmFzZS9wcm94eS10ZW1wIgpjaG1vZCA3MzMgIiRiYXNlL2NsaWVudC1ib2R5IiAiJGJhc2UvcHJveHktdGVtcCIKbmdpbnggLXQgLXEgLWMgIiRiYXNlL25naW54LmNvbmYiIC1wICIkYmFzZSIgPi9kZXYvbnVsbCAyPiYxCnN5c3RlbWQtcnVuIC0tcXVpZXQgLS11bml0PSIkaWQiIC0tcHJvcGVydHk9VHlwZT1leGVjIFwKIC0tcHJvcGVydHk9RHluYW1pY1VzZXI9eWVzIC0tcHJvcGVydHk9IlN0YXRlRGlyZWN0b3J5PSRpZCIgLS1wcm9wZXJ0eT1TdGF0ZURpcmVjdG9yeU1vZGU9MDcwMCBcCiAtLXByb3BlcnR5PSJXb3JraW5nRGlyZWN0b3J5PSRhcHAiIC0tcHJvcGVydHk9IkVudmlyb25tZW50RmlsZT0kYmFzZS9zdGFuZC5lbnYiIFwKIC0tcHJvcGVydHk9UHJvdGVjdFN5c3RlbT1zdHJpY3QgLS1wcm9wZXJ0eT1Qcm90ZWN0SG9tZT15ZXMgXAogLS1wcm9wZXJ0eT0iSW5hY2Nlc3NpYmxlUGF0aHM9LS9zcnYvb2t0YS1kZXNrIC0vdmFyL2xpYi9va3RhLWRlc2sgLS9ldGMvb2t0YS1kZXNrIiAtLXByb3BlcnR5PVByaXZhdGVUbXA9eWVzIFwKIC0tcHJvcGVydHk9Tm9OZXdQcml2aWxlZ2VzPXllcyAtLXByb3BlcnR5PVJlc3RyaWN0U1VJRFNHSUQ9eWVzIC0tcHJvcGVydHk9UHJpdmF0ZURldmljZXM9eWVzIFwKIC0tcHJvcGVydHk9UHJvdGVjdEtlcm5lbFR1bmFibGVzPXllcyAtLXByb3BlcnR5PVByb3RlY3RDb250cm9sR3JvdXBzPXllcyBcCiAtLXByb3BlcnR5PSdSZXN0cmljdEFkZHJlc3NGYW1pbGllcz1BRl9VTklYIEFGX0lORVQgQUZfSU5FVDYnIFwKIC0tcHJvcGVydHk9VU1hc2s9MDA3NyAtLXByb3BlcnR5PVJ1bnRpbWVNYXhTZWM9MTgwMCAtLXByb3BlcnR5PU1lbW9yeU1heD02NDBNIFwKIC0tcHJvcGVydHk9VGFza3NNYXg9MTI4IC0tcHJvcGVydHk9VGltZW91dFN0b3BTZWM9MTUgLS1wcm9wZXJ0eT1LaWxsTW9kZT1jb250cm9sLWdyb3VwIFwKIC0tcHJvcGVydHk9U3RhbmRhcmRPdXRwdXQ9bnVsbCAtLXByb3BlcnR5PVN0YW5kYXJkRXJyb3I9bnVsbCBcCiAvYmluL2Jhc2ggIiRiYXNlL3N0YXJ0LnNoIgpzeXN0ZW1kLXJ1biAtLXF1aWV0IC0tdW5pdD0iJGlkLXRscyIgLS1wcm9wZXJ0eT1UeXBlPWV4ZWMgXAogLS1wcm9wZXJ0eT1SdW50aW1lTWF4U2VjPTE4MDAgLS1wcm9wZXJ0eT1UaW1lb3V0U3RvcFNlYz0xMCBcCiAtLXByb3BlcnR5PU5vTmV3UHJpdmlsZWdlcz15ZXMgLS1wcm9wZXJ0eT1Qcm90ZWN0SG9tZT15ZXMgLS1wcm9wZXJ0eT1Qcml2YXRlVG1wPXllcyBcCiAtLXByb3BlcnR5PVN0YW5kYXJkT3V0cHV0PW51bGwgLS1wcm9wZXJ0eT1TdGFuZGFyZEVycm9yPW51bGwgXAogIiRuZ2lueF9iaW4iIC1jICIkYmFzZS9uZ2lueC5jb25mIiAtcCAiJGJhc2UiIC1nICdkYWVtb24gb2ZmOycKcHl0aG9uMyAtSSAtICIkYmFzZSIgPDwnUFknCmltcG9ydCBqc29uLHRpbWUsdXJsbGliLnJlcXVlc3Qsc3NsLHN5cwpjdHg9c3NsLmNyZWF0ZV9kZWZhdWx0X2NvbnRleHQoKQpkZWYgZ2V0KHBhdGgsaG9zdD0nZGVzay5va3RhYnJldy5ydScpOgogcj11cmxsaWIucmVxdWVzdC5SZXF1ZXN0KCdodHRwOi8vMTI3LjAuMC4xOjE0MTg2JytwYXRoLGhlYWRlcnM9eydIb3N0Jzpob3N0fSkKIHRyeToKICB3aXRoIHVybGxpYi5yZXF1ZXN0LnVybG9wZW4ocix0aW1lb3V0PTMpIGFzIHJlczpyZXR1cm4gcmVzLnN0YXR1cyxyZXMucmVhZCgpCiBleGNlcHQgdXJsbGliLmVycm9yLkhUVFBFcnJvciBhcyBlOnJldHVybiBlLmNvZGUsZS5yZWFkKCkKZm9yIF8gaW4gcmFuZ2UoNDUpOgogdHJ5OgogIGFzc2VydCBnZXQoJy9yZWdpc3RlcicpWzBdPT0yMDAKICBicmVhawogZXhjZXB0IEV4Y2VwdGlvbjp0aW1lLnNsZWVwKDEpCmVsc2U6cmFpc2UgU3lzdGVtRXhpdCgnUHJpdmF0ZSBzdGFuZCBzdGFydHVwIGZhaWxlZCcpCmFzc2VydCBiJ2RhdGEtZGVzay1lbWFpbC1vbmx5JyBpbiBnZXQoJy9yZWdpc3RlcicpWzFdCmFzc2VydCBnZXQoJy9hcGkvc3RhdGUnKVswXT09NDAxCmFzc2VydCBnZXQoJy8nLGhvc3Q9J2ludmFsaWQuZXhhbXBsZScpWzBdPT00MDAKIyBSZWFsIHN5bnRoZXRpYyBhdXRoZW50aWNhdGlvbiBhbmQgREIgcmVhZCBwcm92ZSB0aGUgQVBJLCBub3Qgb25seSBhc3NldHMuCnNldHRpbmdzPWRpY3QobGluZS5zcGxpdCgnPScsMSkgZm9yIGxpbmUgaW4gX19pbXBvcnRfXygncGF0aGxpYicpLlBhdGgoc3lzLmFyZ3ZbMV0sJ3N0YW5kLmVudicpLnJlYWRfdGV4dCgpLnNwbGl0bGluZXMoKSkKYm9keT1qc29uLmR1bXBzKHsnZW1haWwnOnNldHRpbmdzWydURUFNX09XTkVSX0VNQUlMJ10sJ3Bhc3N3b3JkJzpzZXR0aW5nc1snU1RBTkRfUEFTU1dPUkQnXX0pLmVuY29kZSgpCnJlcXVlc3Q9dXJsbGliLnJlcXVlc3QuUmVxdWVzdCgnaHR0cDovLzEyNy4wLjAuMToxNDE4Ni9hcGkvYXV0aC9sb2dpbicsZGF0YT1ib2R5LGhlYWRlcnM9eydIb3N0JzonZGVzay5va3RhYnJldy5ydScsJ09yaWdpbic6J2h0dHBzOi8vZGVzay5va3RhYnJldy5ydScsJ0NvbnRlbnQtVHlwZSc6J2FwcGxpY2F0aW9uL2pzb24nfSkKd2l0aCB1cmxsaWIucmVxdWVzdC51cmxvcGVuKHJlcXVlc3QsdGltZW91dD0xMCkgYXMgcmVzcG9uc2U6CiBhc3NlcnQgcmVzcG9uc2Uuc3RhdHVzPT0yMDAgYW5kIGpzb24ubG9hZChyZXNwb25zZSlbJ29rJ10KIGNvb2tpZT1yZXNwb25zZS5oZWFkZXJzWydTZXQtQ29va2llJ10uc3BsaXQoJzsnLDEpWzBdCnJlcXVlc3Q9dXJsbGliLnJlcXVlc3QuUmVxdWVzdCgnaHR0cDovLzEyNy4wLjAuMToxNDE4Ni9hcGkvc3RhdGUnLGhlYWRlcnM9eydIb3N0JzonZGVzay5va3RhYnJldy5ydScsJ0Nvb2tpZSc6Y29va2llfSkKd2l0aCB1cmxsaWIucmVxdWVzdC51cmxvcGVuKHJlcXVlc3QsdGltZW91dD0xMCkgYXMgcmVzcG9uc2U6CiBhc3NlcnQgcmVzcG9uc2Uuc3RhdHVzPT0yMDAKIGpzb24ubG9hZChyZXNwb25zZSkKIyBWYWxpZGF0ZXMgYWN0dWFsIEZDTSBydW50aW1lIHBhcnNpbmcgd2l0aG91dCBzZW5kaW5nIGEgbm90aWZpY2F0aW9uLgpyZXF1ZXN0PXVybGxpYi5yZXF1ZXN0LlJlcXVlc3QoJ2h0dHA6Ly8xMjcuMC4wLjE6MTQxODYvYXBpL3B1c2gvYW5kcm9pZCcsZGF0YT1iJ3sibW9kZSI6InN0YXR1cyJ9JyxoZWFkZXJzPXsnSG9zdCc6J2Rlc2sub2t0YWJyZXcucnUnLCdPcmlnaW4nOidodHRwczovL2Rlc2sub2t0YWJyZXcucnUnLCdDb29raWUnOmNvb2tpZSwnQ29udGVudC1UeXBlJzonYXBwbGljYXRpb24vanNvbid9KQp3aXRoIHVybGxpYi5yZXF1ZXN0LnVybG9wZW4ocmVxdWVzdCx0aW1lb3V0PTEwKSBhcyByZXNwb25zZToKIGFzc2VydCByZXNwb25zZS5zdGF0dXM9PTIwMCBhbmQganNvbi5sb2FkKHJlc3BvbnNlKVsnZW5hYmxlZCddIGlzIEZhbHNlCmFzc2VydCBqc29uLmxvYWRzKGdldCgnL2Rlc2stdmVyc2lvbi5qc29uJylbMV0pWydidWlsZCddPT0nMTExYzY3Y2IwZWZiMzUzMTc4YzRjODQ3ZDU2ZWViMzQxOGQzMmMyYjMyZTk5YzUwYjY1YTU2ZjQ2Y2UzOTE4MCcKcmVxdWVzdD11cmxsaWIucmVxdWVzdC5SZXF1ZXN0KCdodHRwOi8vMTI3LjAuMC4xOjE0MTg2L2FwaS9hdXRoL2xvZ291dCcsZGF0YT1iJ3t9JyxoZWFkZXJzPXsnSG9zdCc6J2Rlc2sub2t0YWJyZXcucnUnLCdPcmlnaW4nOidodHRwczovL2Rlc2sub2t0YWJyZXcucnUnLCdDb29raWUnOmNvb2tpZSwnQ29udGVudC1UeXBlJzonYXBwbGljYXRpb24vanNvbid9KQp3aXRoIHVybGxpYi5yZXF1ZXN0LnVybG9wZW4ocmVxdWVzdCx0aW1lb3V0PTEwKSBhcyByZXNwb25zZToKIGFzc2VydCByZXNwb25zZS5zdGF0dXM9PTIwMCBhbmQganNvbi5sb2FkKHJlc3BvbnNlKVsnb2snXQpyZXF1ZXN0PXVybGxpYi5yZXF1ZXN0LlJlcXVlc3QoJ2h0dHA6Ly8xMjcuMC4wLjE6MTQxODYvYXBpL3N0YXRlJyxoZWFkZXJzPXsnSG9zdCc6J2Rlc2sub2t0YWJyZXcucnUnLCdDb29raWUnOmNvb2tpZX0pCnRyeTp1cmxsaWIucmVxdWVzdC51cmxvcGVuKHJlcXVlc3QsdGltZW91dD0xMCk7cmFpc2UgQXNzZXJ0aW9uRXJyb3IoJ0xvZ291dCBmYWlsZWQnKQpleGNlcHQgdXJsbGliLmVycm9yLkhUVFBFcnJvciBhcyBlcnJvcjphc3NlcnQgZXJyb3IuY29kZT09NDAxCiMgUHJvZHVjdGlvbiByZWFkLW9ubHkgcHVibGljIGRlc2NyaXB0b3I7IG5ldmVyIG9wZW5zIHByb2R1Y3Rpb24gZGF0YWJhc2UuCndpdGggdXJsbGliLnJlcXVlc3QudXJsb3BlbignaHR0cHM6Ly9kZXNrLm9rdGFicmV3LnJ1L2Rlc2stdmVyc2lvbi5qc29uJyx0aW1lb3V0PTE1LGNvbnRleHQ9Y3R4KSBhcyByOgogYXNzZXJ0IGpzb24ubG9hZChyKVsnYnVpbGQnXT09J2ZlZmUyY2IwMTY5MDA4ZmIxNmZhY2E3ZDhlZmIzYmY4OTk3OTJmNjU0YTE5YWU3YWIyNWYyODc3Njc0NzQyNDknClBZCiMgVmFsaWRhdGUgYWN0dWFsIFRMUyBsaXN0ZW5lciBhbmQgcmVhbCBjZXJ0aWZpY2F0ZSBmb3IgdGhlIGhhcmRjb2RlZCBBUEsgaG9zdC4KW1sgJChjdXJsIC1mc1MgLS1tYXgtdGltZSAxNSAtLW5vcHJveHkgJyonIC0tY29ubmVjdC10byBkZXNrLm9rdGFicmV3LnJ1OjQ0MzoxMjcuMC4wLjE6MTQ0NDMgaHR0cHM6Ly9kZXNrLm9rdGFicmV3LnJ1L2Rlc2stdmVyc2lvbi5qc29uKSA9PSAneyJidWlsZCI6IjExMWM2N2NiMGVmYjM1MzE3OGM0Yzg0N2Q1NmVlYjM0MThkMzJjMmIzMmU5OWM1MGI2NWE1NmY0NmNlMzkxODAifScgXV0KcHJpbnRmICJcJFN0YW5kRW1haWwgPSAnJXMnXG5cJFN0YW5kUGFzc3dvcmQgPSAnJXMnXG4iICIkb3duZXIiICIkcGFzc3dvcmQiCnByaW50ZiAiXCRTdGFuZFBlZXJFbWFpbCA9ICclcydcblwkU3RhbmRQZWVyUGFzc3dvcmQgPSAnJXMnXG4iICIkcmVjaXBpZW50IiAiJHBhc3N3b3JkIgp1bnNldCBwYXNzd29yZApwcmludGYgJ09LVEFfREVTS19QUklWQVRFX1NUQU5EX1JFQURZXG4nCiMgRm9yZWdyb3VuZCBvd25lcnNoaXA6IC1UIFNTSCByZW1haW5zIGF0dGFjaGVkIHVudGlsIEN0cmwrQyBvciB0aGUgMzBtIGxpbWl0LgojIEhlYXJ0YmVhdHMgY29udGFpbiBubyBkYXRhOyBhIGJyb2tlbiBzdGRvdXQgcGlwZSB0cmlnZ2VycyBjbGVhbnVwLgplbmQ9JCgoU0VDT05EUysxNzQwKSkKd2hpbGUgKCggU0VDT05EUyA8IGVuZCApKTsgZG8KIHN5c3RlbWN0bCBpcy1hY3RpdmUgLS1xdWlldCAiJGlkLnNlcnZpY2UiIHx8IGV4aXQgMQogc3lzdGVtY3RsIGlzLWFjdGl2ZSAtLXF1aWV0ICIkaWQtdGxzLnNlcnZpY2UiIHx8IGV4aXQgMQogcHJpbnRmICdcbicKIHNsZWVwIDEwICYgd2FpdCAkIQpkb25lCg=='
function Get-PrivateIPv4([string]$Value) {
    $ip = $null
    if (-not [Net.IPAddress]::TryParse($Value, [ref]$ip) -or
        $ip.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) { throw "Invalid IPv4: $Value" }
    $b = $ip.GetAddressBytes()
    if (-not ($b[0] -eq 10 -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168))) { throw "Use a private LAN IPv4: $Value" }
    return $ip.ToString()
}
$PcLanIp = Get-PrivateIPv4 $PcLanIp
$PhoneIp = Get-PrivateIPv4 $PhoneIp
if ($PcLanIp -eq $PhoneIp) { throw 'PC and phone IP addresses must differ.' }
if (-not (Get-NetIPAddress -AddressFamily IPv4 -IPAddress $PcLanIp -ErrorAction SilentlyContinue)) { throw 'PcLanIp is not assigned to this PC.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Open Windows PowerShell as Administrator.' }
if ($remoteBase64 -cnotmatch '\A[A-Za-z0-9+/]+={0,2}\z') { throw 'Invalid embedded stand script.' }
$sshPath = (Get-Command ssh.exe -ErrorAction Stop).Source
if (-not ('OktaPrivateProxy' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Collections.Concurrent;
public sealed class OktaPrivateProxy : IDisposable {
    TcpListener proxy, pac, localProxy, localPac;
    string phone, pc;
    volatile bool stopped;
    ConcurrentDictionary<TcpClient, byte> clients = new ConcurrentDictionary<TcpClient, byte>();
    public OktaPrivateProxy(string local, string allowed) { pc=local; phone=allowed; }
    public void Start() {
        try {
            proxy=new TcpListener(IPAddress.Parse(pc),18764); proxy.Start(16);
            pac=new TcpListener(IPAddress.Parse(pc),18765); pac.Start(16);
            localProxy=new TcpListener(IPAddress.Loopback,18764); localProxy.Start(16);
            localPac=new TcpListener(IPAddress.Loopback,18765); localPac.Start(16);
            StartAccept(proxy,false,false); StartAccept(pac,true,false);
            StartAccept(localProxy,false,true); StartAccept(localPac,true,true);
        } catch { Dispose(); throw; }
    }
    void StartAccept(TcpListener listener, bool isPac, bool localOnly) {
        Thread t=new Thread(delegate() {
            while(!stopped) {
                TcpClient c;
                try { c=listener.AcceptTcpClient(); } catch { break; }
                IPAddress source=((IPEndPoint)c.Client.RemoteEndPoint).Address;
                if(localOnly ? !IPAddress.IsLoopback(source) : source.ToString()!=phone) { c.Close(); continue; }
                clients.TryAdd(c,0);
                ThreadPool.QueueUserWorkItem(delegate(object unused) { Serve(c,isPac,localOnly); });
            }
        }); t.IsBackground=true; t.Start();
    }
    static void Send(NetworkStream s,string text) { byte[] b=Encoding.ASCII.GetBytes(text); s.Write(b,0,b.Length); }
    void Serve(TcpClient c,bool isPac,bool localOnly) {
        TcpClient upstream=null;
        try {
            c.ReceiveTimeout=10000; c.SendTimeout=10000;
            NetworkStream stream=c.GetStream();
            StringBuilder h=new StringBuilder();
            while(h.Length<8192) {
                int v=stream.ReadByte(); if(v<0) return; h.Append((char)v);
                int n=h.Length;
                if(n>=4 && h[n-4]=='\r' && h[n-3]=='\n' && h[n-2]=='\r' && h[n-1]=='\n') break;
            }
            string header=h.ToString();
            if(!header.EndsWith("\r\n\r\n")) { Send(stream,"HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\n\r\n"); return; }
            string[] first=header.Substring(0,header.IndexOf("\r\n")).Split(' ');
            if(first.Length!=3 || (first[2]!="HTTP/1.1" && first[2]!="HTTP/1.0")) return;
            if(isPac) {
                if(first[0]!="GET" || first[1]!="/proxy.pac") { Send(stream,"HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"); return; }
                string body="function FindProxyForURL(url, host) { if (host.toLowerCase() === 'desk.oktabrew.ru') return 'PROXY "+(localOnly ? "127.0.0.1" : pc)+":18764'; return 'DIRECT'; }\n";
                Send(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/x-ns-proxy-autoconfig\r\nCache-Control: no-store\r\nContent-Length: "+Encoding.ASCII.GetByteCount(body)+"\r\nConnection: close\r\n\r\n"+body);
                return;
            }
            if(first[0]!="CONNECT" || !String.Equals(first[1],"desk.oktabrew.ru:443",StringComparison.OrdinalIgnoreCase)) {
                Send(stream,"HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
            }
            upstream=new TcpClient(); clients.TryAdd(upstream,0);
            Task connect=upstream.ConnectAsync(IPAddress.Loopback,14443);
            if(!connect.Wait(10000)) return;
            Send(stream,"HTTP/1.1 200 Connection Established\r\n\r\n");
            c.ReceiveTimeout=0; c.SendTimeout=0;
            NetworkStream target=upstream.GetStream();
            Task a=stream.CopyToAsync(target), b=target.CopyToAsync(stream);
            Task.WaitAny(a,b);
        } catch { /* Closing either socket terminates both directions. */ }
        finally {
            byte unused;
            if(upstream!=null) { upstream.Close(); clients.TryRemove(upstream,out unused); }
            c.Close(); clients.TryRemove(c,out unused);
        }
    }
    public void Dispose() {
        stopped=true;
        if(proxy!=null) proxy.Stop(); if(pac!=null) pac.Stop();
        if(localProxy!=null) localProxy.Stop(); if(localPac!=null) localPac.Stop();
        foreach(TcpClient c in clients.Keys) c.Close();
    }
}
'@
}
$ruleName = 'OktaDeskPrivateStand-' + [Guid]::NewGuid().ToString('N')
$ssh = $null
$proxy = $null
$ruleCreated = $false
$sshStarted = $false
$routeReady = $false
try {
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = $sshPath
    # SSH inherits console input for its password prompt. The public bootstrap
    # travels as a remote command and runs on the VPS after authentication.
    $start.Arguments = '-o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 -o NumberOfPasswordPrompts=1 -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -T -L 127.0.0.1:14443:127.0.0.1:14443 root@80.78.246.138 "echo OKTA_DESK_SSH_AUTHENTICATED; printf %s ' + $remoteBase64 + ' | base64 --decode | bash"'
    if ($start.Arguments.Length + $sshPath.Length + 3 -ge 32767) { throw 'The stand command exceeds the Windows command line limit.' }
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $ssh = New-Object Diagnostics.Process
    $ssh.StartInfo = $start
    Write-Host 'SSH requires an already verified Ed25519 known_hosts entry. Enter root password only at the SSH prompt.'
    [void]$ssh.Start()
    $sshStarted = $true
    $authenticated = $false
    $ready = $false
    $deadline = [DateTime]::UtcNow.AddMinutes(5)
    $read = $ssh.StandardOutput.ReadLineAsync()
    while (-not $ready) {
        if ($read.IsCompleted) {
            $line = $read.GetAwaiter().GetResult()
            if ($null -eq $line) {
                $phase = if ($authenticated) { 'while starting the private stand' } else { 'before confirming the root login' }
                if ($ssh.WaitForExit(1000)) { throw "SSH exited with code $($ssh.ExitCode) $phase. See the SSH message above." }
                throw "SSH closed its output $phase."
            }
            Write-Host $line
            if ($line -eq 'OKTA_DESK_SSH_AUTHENTICATED') { $authenticated = $true }
            if ($line -eq 'OKTA_DESK_PRIVATE_STAND_READY') { $ready = $true; break }
            $read = $ssh.StandardOutput.ReadLineAsync()
        }
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Timed out waiting for remote readiness.' }
        Start-Sleep -Milliseconds 100
    }
    $versionReply = & curl.exe --fail --silent --show-error --max-time 15 --noproxy '*' --connect-to 'desk.oktabrew.ru:443:127.0.0.1:14443' 'https://desk.oktabrew.ru/desk-version.json'
    if ($LASTEXITCODE -ne 0 -or (ConvertFrom-Json ($versionReply -join "`n")).build -ne '111c67cb0efb353178c4c847d56eeb3418d32c2b32e99c50b65a56f46ce39180') {
        throw 'The private TLS tunnel did not reach the verified web-v116 stand.'
    }
    $proxy = New-Object OktaPrivateProxy($PcLanIp, $PhoneIp)
    New-NetFirewallRule -Name $ruleName -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalAddress $PcLanIp -LocalPort 18764,18765 -RemoteAddress $PhoneIp -Profile Any | Out-Null
    $ruleCreated = $true
    $proxy.Start()
    $routeReady = $true
    Write-Host 'OKTA_DESK_PRIVATE_ROUTE_READY'
    Write-Host "Samsung Wi-Fi proxy: Auto-config; URL http://${PcLanIp}:18765/proxy.pac"
    Write-Host 'PC isolated browser profile: --user-data-dir=<temporary-profile-path> --proxy-pac-url=http://127.0.0.1:18765/proxy.pac'
    Write-Host 'Open the APK configured for https://desk.oktabrew.ru:443. Keep this window open. Ctrl+C to stop.'
    $read = $ssh.StandardOutput.ReadLineAsync()
    while (-not $ssh.HasExited) {
        if ($read.IsCompleted) {
            $line = $read.GetAwaiter().GetResult()
            if ($null -ne $line) { Write-Host $line; $read = $ssh.StandardOutput.ReadLineAsync() }
        }
        Start-Sleep -Milliseconds 200
    }
    if ($ssh.ExitCode -ne 0) { throw "SSH ended (exit $($ssh.ExitCode))." }
} finally {
    if ($null -ne $proxy) { $proxy.Dispose() }
    if ($ruleCreated) { Remove-NetFirewallRule -Name $ruleName -ErrorAction Continue }
    if ($null -ne $ssh) {
        if ($sshStarted -and -not $ssh.HasExited) { $ssh.Kill(); $ssh.WaitForExit() }
        $ssh.Dispose()
    }
    if ($routeReady) { Write-Host 'Stopped. Restore the previous Samsung Wi-Fi proxy setting.' }
}
