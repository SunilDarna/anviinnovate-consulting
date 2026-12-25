# `anvi-aegisgate` Python SDK

```python
from anvi_aegisgate import AegisGateClient

client = AegisGateClient(api_key="ag_live_your_key", user_roles=["support"])
res = client.chat(messages=[{"role": "user", "content": "Summarize refund policy"}])
print(res["choices"][0]["message"]["content"])
```
