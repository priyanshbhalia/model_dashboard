# Agent Playground

Claude Code ke agents ek pixel-art office mein kaam karte dikhte hain. Free agents charger ke paas khade hote hain. Jisko permission ya jawab chahiye, woh **Permission Line** par aakar khada ho jata hai aur aap wahin se allow karte ho, mana karte ho ya jawab dete ho.

## Claude ke andar (hamesha chalu)

Terminal mein Claude Code ke prompt par ek baar:

```
/plugin install agent-playground --marketplace priyanshbhalia/model_dashboard
```

User scope chuno, phir har naye session mein pane apne aap khulega. Desktop app mein: prompt box ke paas **+**, **Plugins**, **Add marketplace** mein `priyanshbhalia/model_dashboard`, phir **Add plugin**.

- Pane band ho gaya ho toh `/playground`.
- Claude ka apna permission dialog bhi chalta hai. Jahan pehle jawab doge wahi lagega.
- Aapke baaki Claude sessions (cloud aur Remote Control wale) bhi usi office mein dikhte hain, har 15 second mein update. Unke andar ke subagents nahi dikhte. Yeh list cloud session ke connection se aati hai; jahan woh na ho, wahan pane sirf apne session ke agents dikhata hai.
- **Team/Enterprise account:** Claude personal mods ko permission ke faisle se door rakhta hai. Wahan agent Permission Line par aata hai, par jawab chat ke dialog se dena hota hai (panel mein buttons nahi aate).
- Terminal mein picture ki jagah list dikhti hai.

## Browser mein (saare local sessions ek saath)

```bash
node web/server.mjs
```

Jo URL aaye use `#` ke saath kholo, phir agents ko is tarah chalao:

```bash
claude --settings web/hooks.json
```

URL kisi ko mat do: usse permissions approve ho sakti hain. Cloud sessions yahan nahi dikhte.

## Test

```bash
claude plugin test .
```

```bash
node --test web/server.test.mjs
```
