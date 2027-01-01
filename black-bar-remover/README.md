# Black Bar Remover

**Publisher: MD Omar Faruque**

এক ক্লিকে ভিডিওর black bar কাটার টুল।

## ব্যবহার

1. Zip-টা extract করুন।
2. ভিডিও ফাইলটা **BlackBarRemover.exe**-র উপর drag করে ছাড়ুন।
3. ব্যস — নিজে black bar খুঁজে permanent crop করে দেবে (GPU encode, সব player-এ bar যাবে — PotPlayer সহ)।

## Right-click থেকে (Send to)

`SendTo-te-Add-Korun.bat` ফাইলটায় double click করুন। এরপর যেকোনো ভিডিওতে
right click → **Send to → Black Bar Remover** দিলেই হবে।

## Player-এ এখনো bar দেখালে

কিছু player instant crop তথ্য মানে না। তখন tool আবার জিজ্ঞেস করবে —
**Permanent GPU crop** বেছে নিলে GPU (hevc_amf) দিয়ে স্থায়ীভাবে কেটে
নতুন H.265 ফাইল বানিয়ে দেবে। GPU না থাকলে CPU দিয়ে করবে।

## নোট

- অন্ধকার scene-এও ঠিকঠাক bar ধরে (cropdetect limit=16)।
- Bar না থাকলে ফাইল একদম untouched থাকে।
- Windows SmartScreen warning আসতে পারে (unsigned) — More info → Run anyway।
