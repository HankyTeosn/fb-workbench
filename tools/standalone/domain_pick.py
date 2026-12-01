# -*- coding: utf-8 -*-
"""
礼品卡外壳域名筛选器
- 生成候选域名（按目标市场语种）
- 规则过滤：长度/连字符/数字比例/商标词/封闭 TLD
- DNS 探测：NXDOMAIN ≈ 大概率可注册（不是权威，最终以注册商为准）

用法：python domain_pick.py
"""
import re
import socket
import subprocess
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

# ---------------------------------------------------------------- 商标黑名单
# 绝对不能出现在域名里：他人商标。轻则被投诉转移，重则广告账户连带封。
TRADEMARK = [
    "valepresente", "tokopedia", "gcash", "shopee", "lazada", "mercado",
    "magalu", "americanas", "rappi", "gopay", "ovo", "dana", "grab",
    "true money", "truemoney", "lotus", "bigc", "seagm", "urbox",
    "gotit", "momo", "zalopay", "vnpay", "bidali", "digitalpurse",
]
# 绝对不能出现的赌博词
GAMBLING = [
    "slot", "casino", "bet", "spin", "jackpot", "poker", "roulette",
    "gamble", "wager", "aposta", "judi", "togel", "kasino", "taruhan",
    "cassino", "taruh", "jackpot", "777", "888",
]
# 封闭 TLD：需要当地税号或实体，外国人拿不到
CLOSED_TLD = [".com.br", ".co.id", ".co.th", ".com.ph", ".co.ve", ".com.vn"]
# 开放 TLD：实时注册，无本地存在要求
OPEN_TLD = [".com", ".gift", ".store", ".shop", ".site", ".cards", ".net"]

# ---------------------------------------------------------------- 候选池
# 命名逻辑：读起来就是个礼品卡/代金券站，且带地域锚定
CANDIDATES = {
    "pt-BR 巴西": [
        "presentecerto", "cartaoja", "resgategift", "giftcardbrasil",
        "voucherbr", "cupombr", "presentebom", "cartaopresente",
        "giftbr", "resgatarapido", "minhacartaopresente", "valegift",
    ],
    "id 印尼": [
        "kartuhadiah", "hadiahkartu", "voucherid", "kodehadiah",
        "kartubagus", "tukarkartu", "giftcardid", "promoid",
    ],
    "tl 菲律宾": [
        "giftcardph", "voucherph", "karturegalo", "giftcardpinoy",
        "promoph", "tukarkartu", "giftcardpilipinas",
    ],
    "th 泰国": [
        "giftcardth", "promoth", "battrgift", "kardth",
    ],
    "vi 越南": [
        "thequatang", "vouchervn", "maqua", "quatangso",
        "thequa", "giftcardvn",
    ],
}

# 通用后缀，跨市场都能挂
SUFFIXES = [".com", ".gift", ".store", ".site"]


def rule_check(domain: str):
    """返回 (是否通过, 原因列表)"""
    problems = []
    name = domain
    for tld in sorted(CLOSED_TLD + OPEN_TLD, key=len, reverse=True):
        if domain.endswith(tld):
            name = domain[: -len(tld)]
            break

    low = domain.lower()
    for w in TRADEMARK:
        if w in low:
            problems.append(f"商标 {w}")
    for w in GAMBLING:
        if w in low:
            problems.append(f"赌博词 {w}")

    for tld in CLOSED_TLD:
        if domain.endswith(tld):
            problems.append(f"封闭 TLD {tld}（需当地税号/实体）")

    if not any(domain.endswith(t) for t in OPEN_TLD):
        problems.append("非开放 TLD")

    if len(name) > 20:
        problems.append(f"主名过长 {len(name)}")
    if name.count("-") > 1:
        problems.append("连字符过多")
    if re.search(r"\d", name):
        problems.append("含数字（像刷站）")

    return (not problems), problems


def dns_state(domain: str) -> str:
    """NXDOMAIN ≈ 大概率未注册。不是权威判断。"""
    try:
        socket.getaddrinfo(domain, None)
        return "解析中→已注册"
    except socket.gaierror as e:
        # getaddrinfo 不总能区分 NXDOMAIN 和超时，用 nslookup 复核
        try:
            out = subprocess.run(
                ["nslookup", "-type=A", domain, "1.1.1.1"],
                capture_output=True, text=True, timeout=8,
            ).stdout
            if "NXDOMAIN" in out or "can't find" in out.lower():
                return "NXDOMAIN→可能空闲"
            return "有响应→已注册"
        except Exception:
            return "探测失败"


def main():
    rows = []
    for market, names in CANDIDATES.items():
        for n in names:
            for s in SUFFIXES:
                d = n + s
                ok, problems = rule_check(d)
                if not ok:
                    continue
                rows.append((market, d, dns_state(d)))

    # 只打印 NXDOMAIN 的，已注册的略过
    free = [r for r in rows if "空闲" in r[2]]
    taken = [r for r in rows if "已注册" in r[2]]

    print(f"候选 {len(rows)} 个 | 可能空闲 {len(free)} | 已注册 {len(taken)}\n")
    cur = None
    for market, d, st in free:
        if market != cur:
            print(f"── {market} ──")
            cur = market
        print(f"  {d:<28} {st}")

    print(f"\n【已注册，需换名】{len(taken)} 个：")
    print("  " + " · ".join(d for _, d, _ in taken[:30]))


if __name__ == "__main__":
    main()
