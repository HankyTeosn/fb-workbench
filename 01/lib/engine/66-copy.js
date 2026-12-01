/**
 * FB Ad Export Cleaner — 核心逻辑 · 分片 6.6/7：语言位文案随机化（过审用通用文案）
 *
 * 背景：多语言广告里每个语言位都有自己的一套标题/正文。真正投的素材和落地页只想给一部分人看，
 *       其余语言位放的是「中性、与广告内容无关」的通用文案——审核看到的是这一版，跑量的是另一版。
 *       一条条手写十套外语不现实，所以这里做两件事：
 *         1）内置一份离线通用文案库（20 种常用语言，标题/正文各若干条，够直接出文件）；
 *         2）给出联网生成的提示词与解析器（OpenAI 兼容接口，在 workbench.js 里 fetch），
 *            语言池里其余语言靠它补齐。
 *
 * 边界：本文件不联网、不碰 DOM。fetch 与权限申请都在 workbench.js。
 * 加载顺序：65-lang.js 之后、70-io.js 之前（见 lib/engine/index.txt）。
 */
(function (root) {
  'use strict';
  var E = root.FBAdCleaner || (root.FBAdCleaner = {});

  /* —— 离线通用文案库 ——
     写法约束（也是给联网生成用的约束）：跟具体业务无关、不承诺收益、不提品牌/站点/金额、
     不带链接、不带 emoji、不带「中奖 / 保证 / 立刻」这类词。就是一句不咸不淡的日常推广语。 */
  var GENERIC_COPY = {
    'English': {
      titles: ['Fresh picks updated today', 'A little something for your feed', 'New this week — take a look'],
      bodies: ['We refreshed our picks this week. Take a look whenever you have a minute.',
        'Something light for your spare moment — browse at your own pace.',
        'A small update, no rush. Explore it whenever you like.']
    },
    'Portuguese': {
      titles: ['Novidades atualizadas hoje', 'Um detalhe novo para o seu feed', 'Veja o que mudou esta semana'],
      bodies: ['Atualizamos nossa seleção esta semana. Dê uma olhada quando puder.',
        'Algo leve para o seu tempo livre — explore no seu ritmo.',
        'Uma pequena atualização, sem pressa. Confira quando quiser.']
    },
    'Spanish': {
      titles: ['Novedades actualizadas hoy', 'Algo nuevo para tu feed', 'Mira lo que cambió esta semana'],
      bodies: ['Actualizamos la selección esta semana. Échale un vistazo cuando puedas.',
        'Algo ligero para tu rato libre: explóralo a tu ritmo.',
        'Una pequeña actualización, sin prisa. Míralo cuando quieras.']
    },
    'German': {
      titles: ['Heute aktualisierte Auswahl', 'Etwas Neues für deinen Feed', 'Das hat sich diese Woche geändert'],
      bodies: ['Wir haben unsere Auswahl diese Woche erneuert. Schau ruhig mal rein.',
        'Etwas Leichtes für zwischendurch – stöbere in deinem Tempo.',
        'Ein kleines Update, keine Eile. Sieh es dir an, wann du magst.']
    },
    'French': {
      titles: ['Sélection mise à jour aujourd’hui', 'Un peu de nouveauté pour ton fil', 'Ce qui a changé cette semaine'],
      bodies: ['Nous avons rafraîchi notre sélection cette semaine. Jette un œil quand tu veux.',
        'Quelque chose de léger pour ton temps libre — à découvrir à ton rythme.',
        'Une petite mise à jour, sans urgence. Regarde quand ça te dit.']
    },
    'Italian': {
      titles: ['Selezione aggiornata oggi', 'Qualcosa di nuovo per il tuo feed', 'Le novità di questa settimana'],
      bodies: ['Abbiamo aggiornato la selezione questa settimana. Dai un’occhiata quando vuoi.',
        'Qualcosa di leggero per il tempo libero: esplora con calma.',
        'Un piccolo aggiornamento, senza fretta. Guarda quando ti va.']
    },
    'Dutch': {
      titles: ['Vandaag bijgewerkte selectie', 'Iets nieuws voor je feed', 'Dit is er deze week veranderd'],
      bodies: ['We hebben onze selectie deze week vernieuwd. Neem gerust een kijkje.',
        'Iets luchtigs voor je vrije moment — blader op je eigen tempo.',
        'Een kleine update, geen haast. Bekijk het wanneer je wilt.']
    },
    'Polish': {
      titles: ['Zaktualizowany wybór na dziś', 'Coś nowego do Twojego feedu', 'Co zmieniło się w tym tygodniu'],
      bodies: ['Odświeżyliśmy nasz wybór w tym tygodniu. Zajrzyj, kiedy znajdziesz chwilę.',
        'Coś lekkiego na wolny moment — przeglądaj we własnym tempie.',
        'Mała aktualizacja, bez pośpiechu. Zobacz, kiedy chcesz.']
    },
    'Russian': {
      titles: ['Подборка обновлена сегодня', 'Кое-что новое для вашей ленты', 'Что изменилось на этой неделе'],
      bodies: ['Мы обновили подборку на этой неделе. Загляните, когда будет минутка.',
        'Небольшая подборка на свободную минуту — смотрите в своём темпе.',
        'Небольшое обновление, без спешки. Посмотрите, когда захотите.']
    },
    'Turkish': {
      titles: ['Seçkiler bugün güncellendi', 'Akışınız için küçük bir yenilik', 'Bu hafta neler değişti'],
      bodies: ['Seçkilerimizi bu hafta yeniledik. Vaktiniz olduğunda göz atın.',
        'Boş bir anınız için hafif bir seçki — kendi hızınızda gezin.',
        'Küçük bir güncelleme, acele yok. İstediğinizde bakın.']
    },
    'Arabic': {
      titles: ['تحديثات جديدة اليوم', 'شيء بسيط لموجزك', 'ما تغيّر هذا الأسبوع'],
      bodies: ['جدّدنا اختياراتنا هذا الأسبوع. ألقِ نظرة عندما يتاح لك الوقت.',
        'شيء خفيف لوقت فراغك — تصفّح على راحتك.',
        'تحديث صغير، دون عجلة. اطّلع عليه متى شئت.']
    },
    'Hindi': {
      titles: ['आज नई सामग्री जोड़ी गई', 'आपकी फ़ीड के लिए कुछ नया', 'इस हफ़्ते क्या बदला'],
      bodies: ['इस हफ़्ते हमने अपनी सामग्री अपडेट की है। जब समय मिले, एक नज़र डालें।',
        'खाली समय के लिए कुछ हल्का — अपनी रफ़्तार से देखें।',
        'छोटा-सा अपडेट, कोई जल्दी नहीं। जब चाहें देख लें।']
    },
    'Indonesian': {
      titles: ['Pilihan diperbarui hari ini', 'Sedikit hal baru untuk beranda', 'Yang berubah minggu ini'],
      bodies: ['Kami memperbarui pilihan minggu ini. Lihat kapan pun Anda sempat.',
        'Sesuatu yang ringan untuk waktu luang — jelajahi sesuai tempo Anda.',
        'Pembaruan kecil, tanpa buru-buru. Cek kapan Anda mau.']
    },
    'Vietnamese': {
      titles: ['Lựa chọn vừa được cập nhật', 'Một chút mới cho bảng tin', 'Tuần này có gì thay đổi'],
      bodies: ['Chúng tôi vừa làm mới lựa chọn trong tuần này. Xem khi bạn rảnh nhé.',
        'Một chút nhẹ nhàng cho lúc rảnh — xem theo nhịp của bạn.',
        'Cập nhật nhỏ, không gấp. Xem khi bạn muốn.']
    },
    'Thai': {
      titles: ['อัปเดตตัวเลือกใหม่วันนี้', 'มีอะไรใหม่ในฟีดของคุณ', 'สัปดาห์นี้มีอะไรเปลี่ยน'],
      bodies: ['เราอัปเดตตัวเลือกในสัปดาห์นี้ ลองดูเมื่อคุณมีเวลา',
        'ของเบา ๆ สำหรับเวลาว่าง ดูตามจังหวะของคุณ',
        'อัปเดตเล็ก ๆ ไม่ต้องรีบ ดูเมื่อไหร่ก็ได้']
    },
    'Chinese (Simplified)': {
      titles: ['今日精选已更新', '给你的信息流加点新鲜', '本周有些小变化'],
      bodies: ['本周我们更新了精选内容，有空可以看一眼。',
        '闲暇时看看，不必着急，按自己的节奏来。',
        '一次小更新，慢慢看就好。']
    },
    'Traditional Chinese (Taiwan)': {
      titles: ['今日精選已更新', '給你的動態加點新鮮', '本週有些小變化'],
      bodies: ['本週我們更新了精選內容，有空可以看一下。',
        '閒暇時看看，不用急，照自己的節奏就好。',
        '小小更新，慢慢看就好。']
    },
    'Traditional Chinese (Hong Kong)': {
      titles: ['今日精選已更新', '畀你嘅動態加啲新意', '今個星期有啲小變化'],
      bodies: ['今個星期我哋更新咗精選內容，得閒可以睇下。',
        '唔急，慢慢睇，跟自己節奏就得。',
        '小小更新，得閒先睇都冇問題。']
    },
    'Frisian': {
      titles: ['Nij ferskynd hjoed', 'In bytsje foar dyn feed', 'Dizze wike fernijd'],
      bodies: ['Wy hawwe dizze wike ús seleksje ferfrische. Sjoch ris as do tiid hast.',
        'Wat lichts foar even tusken troch — besjoch it yn dyn eigen tempo.',
        'In lyts bywurkjen, gjin haast. Nim in kykje wannear do wolst.']
    },
    /* Latin 留着：FB 语种表里有它，离线文案要覆盖全 65 种。
       Meta 广告的 adlocale 表里没有它的编号（la_VA），所以它不进随机语言池
       （LANG_POOL_TEXT），否则随机到就等于白扔一个语言位。 */
    'Latin': {
      titles: ['Nova hodie composita', 'Paulum pro indice tuo', 'Haec hebdomas mutata'],
      bodies: ['Delectum nostrum hac hebdomade renovavimus. Inspice cum tibi vacat.',
        'Aliquid leve ad momentum otii — tuo arbitrio percurre.',
        'Parva renovatio, nihil properandum. Vide quando voles.']
    },
    'Japanese': {
      titles: ['本日のピックアップを更新', 'フィードに小さな新しさを', '今週の変更点'],
      bodies: ['今週セレクトを更新しました。お時間のあるときにどうぞ。',
        'すきま時間に軽くどうぞ。自分のペースで見てください。',
        '小さな更新です。急がず、気が向いたときに。']
    },
    'Korean': {
      titles: ['오늘의 추천 업데이트', '피드에 작은 새로움', '이번 주 바뀐 점'],
      bodies: ['이번 주 추천 목록을 새로 정리했습니다. 시간 되실 때 둘러보세요.',
        '여유로운 순간에 가볍게 보세요. 편한 속도로 둘러보시면 됩니다.',
        '작은 업데이트입니다. 서두르지 말고 보고 싶을 때 보세요.']
    },
    'Filipino': {
      titles: ['Na-update ang mga pili ngayon', 'Kaunting bago para sa feed mo', 'Ano ang nagbago ngayong linggo'],
      bodies: ['Binago namin ang aming mga pili ngayong linggo. Tingnan mo kapag may oras ka.',
        'Magaan na pili para sa bakanteng oras — tingnan sa sarili mong bilis.',
        'Maliit na update, walang madalian. Tingnan kapag gusto mo.']
    },
    'Malay': {
      titles: ['Pilihan dikemas kini hari ini', 'Sedikit baharu untuk suapan anda', 'Apa yang berubah minggu ini'],
      bodies: ['Kami mengemas kini pilihan minggu ini. Lihat bila anda ada masa.',
        'Sesuatu ringan untuk waktu lapang — terokai mengikut rentak anda.',
        'Kemas kini kecil, tiada tergesa-gesa. Lihat bila anda mahu.']
    },
    'Swedish': {
      titles: ['Nytt urval uppdaterat i dag', 'Något litet för ditt flöde'],
      bodies: ['Vi har fräschat upp urvalet den här veckan. Titta när du har en stund.',
        'Något lätt för lediga stunder — bläddra i din egen takt.']
    },
    'Danish': {
      titles: ['Nyt udvalg opdateret i dag', 'Lidt nyt til dit feed'],
      bodies: ['Vi har opdateret udvalget i denne uge. Kig forbi, når du har tid.',
        'Noget let til et ledigt øjeblik — kig dig omkring i dit eget tempo.']
    },
    'Norwegian': {
      titles: ['Nytt utvalg oppdatert i dag', 'Litt nytt i feeden din'],
      bodies: ['Vi har oppdatert utvalget denne uken. Ta en titt når du har tid.',
        'Noe lett for en ledig stund — se deg rundt i ditt eget tempo.']
    },
    'Finnish': {
      titles: ['Uusi valikoima päivitetty', 'Vähän uutta syötteeseesi'],
      bodies: ['Päivitimme valikoiman tällä viikolla. Katso, kun sinulla on hetki.',
        'Jotain kevyttä vapaahetkeen — selaa omaan tahtiisi.']
    },
    'Czech': {
      titles: ['Dnes aktualizovaný výběr', 'Něco nového pro váš feed'],
      bodies: ['Tento týden jsme obnovili výběr. Podívejte se, až budete mít chvilku.',
        'Něco lehkého na volnou chvíli — procházejte svým tempem.']
    },
    'Greek': {
      titles: ['Ενημερωμένη επιλογή σήμερα', 'Κάτι νέο για τη ροή σου'],
      bodies: ['Ανανεώσαμε την επιλογή αυτή την εβδομάδα. Ρίξε μια ματιά όποτε έχεις χρόνο.',
        'Κάτι ελαφρύ για τον ελεύθερο χρόνο σου — περιηγήσου με τον ρυθμό σου.']
    },
    'Hebrew': {
      titles: ['מבחר מעודכן להיום', 'משהו חדש בפיד שלך'],
      bodies: ['עדכנו את המבחר השבוע. שווה הצצה כשיש לך רגע.',
        'משהו קליל לזמן פנוי — עיין בקצב שלך.']
    },
    'Romanian': {
      titles: ['Selecție actualizată astăzi', 'Ceva nou pentru feedul tău'],
      bodies: ['Am reîmprospătat selecția săptămâna aceasta. Aruncă o privire când ai timp.',
        'Ceva ușor pentru timpul liber — răsfoiește în ritmul tău.']
    },
    'Ukrainian': {
      titles: ['Добірку оновлено сьогодні', 'Дещо нове для вашої стрічки'],
      bodies: ['Ми оновили добірку цього тижня. Зазирніть, коли матимете хвилинку.',
        'Щось легке на вільну хвилину — перегляньте у своєму темпі.']
    },
    'Hungarian': {
      titles: ['Ma frissített válogatás', 'Valami új a hírfolyamodban'],
      bodies: ['Ezen a héten frissítettük a válogatást. Vess egy pillantást, ha van időd.',
        'Valami könnyed szabadidődre — böngéssz a saját tempódban.']
    },
    'Catalan': {
      titles: ['Selecció actualitzada avui', 'Una mica de novetat per al teu feed'],
      bodies: ['Hem renovat la selecció aquesta setmana. Fes-hi un cop d’ull quan puguis.',
        'Alguna cosa lleugera per al temps lliure: explora al teu ritme.']
    },
    'Bulgarian': {
      titles: ['Обновена селекция днес', 'Нещо ново за твоя канал'],
      bodies: ['Обновихме селекцията тази седмица. Погледни, когато имаш минута.',
        'Нещо леко за свободното време — разгледай със своето темпо.']
    },
    'Croatian': {
      titles: ['Ažuriran izbor za danas', 'Nešto novo za tvoj feed'],
      bodies: ['Ovog smo tjedna osvježili izbor. Baci pogled kad imaš trenutak.',
        'Nešto lagano za slobodno vrijeme — pregledaj svojim tempom.']
    },
    'Serbian': {
      titles: ['Ажуриран избор за данас', 'Нешто ново за твој фид'],
      bodies: ['Освежили смо избор ове недеље. Погледај кад имаш тренутак.',
        'Нешто лагано за слободно време — прегледај својим темпом.']
    },
    'Slovak': {
      titles: ['Dnes aktualizovaný výber', 'Niečo nové pre váš feed'],
      bodies: ['Tento týždeň sme obnovili výber. Pozrite sa, keď budete mať chvíľku.',
        'Niečo ľahké na voľnú chvíľu — prechádzajte svojím tempom.']
    },
    'Lithuanian': {
      titles: ['Šiandien atnaujinta atranka', 'Šis tas naujo tavo sraute'],
      bodies: ['Šią savaitę atnaujinome atranką. Užmesk akį, kai turėsi minutę.',
        'Kažkas lengvo laisvai minutei — naršyk savo tempu.']
    },
    'Latvian': {
      titles: ['Šodien atjaunināta izlase', 'Kaut kas jauns tavā plūsmā'],
      bodies: ['Šonedēļ atjaunojām izlasi. Ieskaties, kad būs brīva brīdis.',
        'Kaut kas viegls brīvam brīdim — pārlūko savā tempā.']
    },
    'Estonian': {
      titles: ['Täna uuendatud valik', 'Midagi uut sinu voos'],
      bodies: ['Uuendasime sel nädalal valikut. Heida pilk, kui aega on.',
        'Midagi kerget vabale hetkele — sirvi omas tempos.']
    },
    'Slovenian': {
      titles: ['Danes posodobljen izbor', 'Nekaj novega za tvoj vir'],
      bodies: ['Ta teden smo osvežili izbor. Poglej, ko imaš trenutek.',
        'Nekaj lahkega za prosti čas — brskaj v svojem tempu.']
    },
    'Afrikaans': {
      titles: ['Vandag se keuses opgedateer', 'Iets nuuts vir jou voer'],
      bodies: ['Ons het die keuses hierdie week opgedateer. Kyk gerus in wanneer jy tyd het.',
        'Iets ligs vir ’n oop oomblik — blaai op jou eie pas.']
    },
    'Swahili': {
      titles: ['Chaguo zimesasishwa leo', 'Kitu kipya kwenye mtiririko wako'],
      bodies: ['Tumesasisha chaguo wiki hii. Tazama ukipata nafasi.',
        'Kitu chepesi kwa wakati wako wa mapumziko — vinjari kwa kasi yako.']
    },
    'Urdu': {
      titles: ['آج نئی ترتیبات شامل', 'آپ کی فیڈ کے لیے کچھ نیا'],
      bodies: ['اس ہفتے ہم نے انتخاب کو تازہ کیا ہے۔ وقت ملے تو ایک نظر ڈالیں۔',
        'فرصت کے لمحے کے لیے ہلکا سا کچھ — اپنی رفتار سے دیکھیں۔']
    },
    'Persian': {
      titles: ['انتخاب امروز به‌روز شد', 'چیزی تازه برای فید شما'],
      bodies: ['این هفته انتخاب‌ها را به‌روز کردیم. هر وقت فرصت داشتید نگاهی بیندازید.',
        'چیزی سبک برای وقت آزاد — با سرعت خودتان مرور کنید.']
    },
    'Tamil': {
      titles: ['இன்று புதிய தேர்வுகள்', 'உங்கள் ஊட்டத்திற்கு புதியது'],
      bodies: ['இந்த வாரம் தேர்வுகளைப் புதுப்பித்தோம். நேரம் கிடைக்கும்போது பாருங்கள்.',
        'ஓய்வு நேரத்திற்கு இலகுவான ஒன்று — உங்கள் வேகத்தில் பாருங்கள்.']
    },
    'Marathi': {
      titles: ['आज नवीन निवड जोडली', 'तुमच्या फीडसाठी काही नवीन'],
      bodies: ['या आठवड्यात आम्ही निवड अद्ययावत केली. वेळ मिळेल तेव्हा पाहा.',
        'मोकळ्या वेळेसाठी हलके काहीतरी — तुमच्या वेगाने पाहा.']
    },
    'Kazakh': {
      titles: ['Бүгін таңдау жаңартылды', 'Таспаңызға жаңалық'],
      bodies: ['Осы аптада таңдауды жаңарттық. Уақытыңыз болғанда қараңыз.',
        'Бос уақытқа арналған жеңіл нәрсе — өз қарқыныңызбен шолыңыз.']
    },
    'Nepali': {
      titles: ['आज नयाँ छनोट थपियो', 'तपाईंको फिडका लागि केही नयाँ'],
      bodies: ['यो हप्ता हामीले छनोट अद्यावधिक गरेका छौं। समय हुँदा हेर्नुहोस्।',
        'खाली समयका लागि हल्का केही — आफ्नै गतिमा हेर्नुहोस्।']
    },
    'Albanian': {
      titles: ['Përzgjedhja u përditësua sot', 'Diçka e re për feed-in tënd'],
      bodies: ['Përditësuam përzgjedhjen këtë javë. Hidhi një sy kur të kesh kohë.',
        'Diçka e lehtë për kohën e lirë — shfleto me ritmin tënd.']
    },
    'Bosnian': {
      titles: ['Ažuriran izbor za danas', 'Nešto novo za tvoj feed'],
      bodies: ['Osvježili smo izbor ove sedmice. Pogledaj kad imaš trenutak.',
        'Nešto lagano za slobodno vrijeme — pregledaj svojim tempom.']
    },
    'Macedonian': {
      titles: ['Денес ажуриран избор', 'Нешто ново за твојот фид'],
      bodies: ['Оваа недела го освеживме изборот. Погледни кога ќе имаш момент.',
        'Нешто лесно за слободно време — разгледај со свое темпо.']
    },
    'Azerbaijani': {
      titles: ['Bu gün seçim yeniləndi', 'Lentiniz üçün yeni bir şey'],
      bodies: ['Bu həftə seçimi yenilədik. Vaxtınız olanda nəzər salın.',
        'Boş vaxt üçün yüngül bir şey — öz temrinizlə baxın.']
    },
    'Armenian': {
      titles: ['Ընտրանին թարմացվել է այսօր', 'Նոր բան ձեր հոսքում'],
      bodies: ['Այս շաբաթ թարմացրինք ընտրանին։ Նայեք, երբ ժամանակ ունենաք։',
        'Թեթև բան ազատ պահի համար — դիտեք ձեր տեմպով։']
    },
    'Icelandic': {
      titles: ['Uppfært úrval í dag', 'Eitthvað nýtt í straumnum þínum'],
      bodies: ['Við uppfærðum úrvalið í þessari viku. Kíktu þegar þú hefur stund.',
        'Eitthvað létt fyrir lausa stund — skoðaðu á þínum hraða.']
    },
    'Georgian': {
      titles: ['დღეს განახლებული შერჩევა', 'რაღაც ახალი თქვენს ლენტაში'],
      bodies: ['ამ კვირას შერჩევა განვაახლეთ. გადახედეთ, როცა დრო გექნებათ.',
        'რაღაც მსუბუქი თავისუფალი წუთისთვის — დაათვალიერეთ თქვენი ტემპით.']
    },
    'Esperanto': {
      titles: ['Hodiaŭ ĝisdatigita elekto', 'Io nova por via fluo'],
      bodies: ['Ni refreŝigis la elekton ĉi-semajne. Rigardu kiam vi havas momenton.',
        'Io malpeza por libera momento — tralegu laŭ via ritmo.']
    },
    'Basque': {
      titles: ['Gaur eguneratutako hautaketa', 'Zerbait berria zure jarioan'],
      bodies: ['Aste honetan hautaketa berritu dugu. Begiratu denbora duzunean.',
        'Zerbait arina denbora librean — arakatu zure erritmoan.']
    },
    'Irish': {
      titles: ['Rogha nuashonraithe inniu', 'Rud nua do do fheiste'],
      bodies: ['D’athnuaimid an rogha an tseachtain seo. Caith súil nuair a bheidh am agat.',
        'Rud éadrom do do chuid ama saor — brabhsáil ar do luas féin.']
    },
    'Welsh': {
      titles: ['Detholiad wedi’i ddiweddaru heddiw', 'Rhywbeth newydd i’th ffrwd'],
      bodies: ['Fe wnaethon ni adnewyddu’r detholiad yr wythnos hon. Cymer olwg pan fydd amser gen ti.',
        'Rhywbeth ysgafn i amser rhydd — portha ar dy gyflymder dy hun.']
    },
    'Malayalam': {
      titles: ['ഇന്ന് പുതിയ തിരഞ്ഞെടുപ്പ്', 'നിങ്ങളുടെ ഫീഡിലേക്ക് പുതിയത്'],
      bodies: ['ഈ ആഴ്ച തിരഞ്ഞെടുപ്പ് പുതുക്കി. സമയം കിട്ടുമ്പോൾ നോക്കൂ.',
        'ഒഴിവു സമയത്തിന് ലഘുവായത് — നിങ്ങളുടെ വേഗത്തിൽ കാണൂ.']
    },
    'Belarusian': {
      titles: ['Сёння абноўленая падборка', 'Нешта новае для вашай стужкі'],
      bodies: ['Мы абнавілі падборку на гэтым тыдні. Зазірніце, калі будзе хвілінка.',
        'Нешта лёгкае на вольную хвіліну — праглядзіце ў сваім тэмпе.']
    },
    'Kurdish (Kurmanji)': {
      titles: ['Hilbijartin îro hate nûkirin', 'Tiştek nû ji bo feeda te'],
      bodies: ['Em vê hefteyê hilbijartinê nû kir. Dema te hebû, awarte bike.',
        'Tiştek sivik ji bo dema vala — bi leza xwe binêre.']
    }
  };

  function normLang(s) {
    return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function hashCode(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
    }
    return h >>> 0;
  }

  /* —— 高频语言的补充文案 ——
     主库每种语言 3 套，同一条广告组里 8 条广告轮换还是会撞。这里给投放最常用的
     20 多种语言各再加 3 套，轮换空间翻到 6 套。格式：[标题1..3, 正文1..3]。 */
  var EXTRA_COPY = {
    'English': ['Saved a few things for later', 'Picked a little differently today', 'Take a slow look around',
      'Nothing urgent here. Just a few things worth a second glance.', 'Kept it simple this time. Wander through whenever.',
      'An ordinary update. Look around for a minute if you feel like it.'],
    'Portuguese': ['Guardamos algumas coisas para depois', 'Hoje escolhemos um pouco diferente', 'Dê uma olhada sem pressa',
      'Nada urgente por aqui. Só algumas coisas que valem uma segunda olhada.', 'Ficou simples desta vez. Passeie por aqui quando der vontade.',
      'Uma atualização comum. Olhe ao redor por um minuto, se quiser.'],
    'Spanish': ['Guardamos algunas cosas para luego', 'Hoy elegimos distinto', 'Mira con calma un rato',
      'Nada urgente por aquí. Solo algunas cosas que merecen otra mirada.', 'Lo dejamos sencillo esta vez. Pasea por aquí cuando te apetezca.',
      'Una actualización normal. Echa un vistazo un minuto si te apetece.'],
    'German': ['Ein paar Sachen aufgehoben', 'Heute etwas anders ausgewählt', 'Nimm dir kurz Zeit zum Stöbern',
      'Nichts Dringendes hier. Nur ein paar Dinge, die einen zweiten Blick wert sind.', 'Diesmal ganz schlicht. Schau vorbei, wenn dir danach ist.',
      'Ein ganz normales Update. Sieh dich eine Minute um, wenn du magst.'],
    'French': ['Quelques trouvailles mises de côté', 'Choix un peu différent aujourd’hui', 'Prends le temps de regarder',
      'Rien d’urgent ici. Juste quelques choses qui valent un second regard.', 'On a fait simple cette fois. Promène-toi par ici quand ça te dit.',
      'Une mise à jour toute simple. Jette un œil une minute si le cœur t’en dit.'],
    'Italian': ['Qualcosa messo da parte', 'Oggi scelte un po’ diverse', 'Guardati intorno con calma',
      'Niente di urgente qui. Solo qualche cosa che merita un secondo sguardo.', 'Questa volta è semplice. Dai un’occhiata quando ti va.',
      'Un aggiornamento normale. Gira un minuto qui se ti va.'],
    'Dutch': ['Een paar dingen bewaard', 'Vandaag net even anders gekozen', 'Neem rustig de tijd',
      'Niets dringends hier. Alleen een paar dingen die een tweede blik waard zijn.', 'Deze keer simpel gehouden. Kijk rond wanneer je zin hebt.',
      'Een gewone update. Neem een minuutje de tijd als je wilt.'],
    'Polish': ['Kilka rzeczy na później', 'Dziś wybór trochę inny', 'Zajrzyj bez pośpiechu',
      'Nic pilnego. Kilka rzeczy, które warto zobaczyć drugi raz.', 'Tym razem prosto. Rozejrzyj się, kiedy najdzie ochota.',
      'Zwykła aktualizacja. Zobacz przez chwilę, jeśli masz ochotę.'],
    'Russian': ['Кое-что отложили на потом', 'Сегодня выбрали иначе', 'Посмотрите не спеша',
      'Ничего срочного. Просто несколько вещей, на которые стоит взглянуть ещё раз.', 'В этот раз всё просто. Загляните, когда будет настроение.',
      'Обычное обновление. Посмотрите вокруг минутку, если захочется.'],
    'Turkish': ['Birkaç şeyi sonraya ayırdık', 'Bugün biraz farklı seçtik', 'Acele etmeden bir göz at',
      'Acelesi yok. Sadece ikinci bir bakışı hak eden birkaç şey.', 'Bu sefer sade tuttuk. Canın istediğinde göz gezdir.',
      'Sıradan bir güncelleme. İstersen bir dakika etrafına bak.'],
    'Arabic': ['احتفظنا ببعض الأشياء', 'اخترنا اليوم بشكل مختلف', 'خُذ وقتك في التصفح',
      'لا شيء عاجل هنا. فقط بعض الأشياء التي تستحق نظرة ثانية.', 'أبقيناها بسيطة هذه المرة. تجوّل هنا حين ترغب.',
      'تحديث عادي. ألقِ نظرة لدقيقة إن أردت.'],
    'Hindi': ['कुछ चीज़ें बाद के लिए रखीं', 'आज कुछ अलग चुना', 'आराम से देखिए',
      'यहाँ कोई जल्दी नहीं है। बस कुछ चीज़ें जो दोबारा देखने लायक हैं।', 'इस बार सरल रखा है। मन करे तो एक बार घूम लीजिए।',
      'सामान्य सा अपडेट। चाहें तो एक मिनट देख लीजिए।'],
    'Indonesian': ['Beberapa hal kami simpan', 'Hari ini pilihannya beda', 'Lihat santai saja',
      'Tidak ada yang mendesak. Hanya beberapa hal yang layak dilihat lagi.', 'Kali ini kami buat sederhana. Mampir saja kapan pun.',
      'Pembaruan biasa. Lihat sebentar kalau memang mau.'],
    'Vietnamese': ['Vài thứ để dành xem sau', 'Hôm nay chọn hơi khác', 'Cứ xem thong thả',
      'Không có gì gấp. Chỉ vài thứ đáng xem lại một lần nữa.', 'Lần này để đơn giản thôi. Ghé xem khi nào rảnh.',
      'Một cập nhật bình thường. Xem một phút nếu bạn muốn.'],
    'Thai': ['เก็บไว้ดูทีหลังหลายอย่าง', 'วันนี้เลือกต่างไปหน่อย', 'ค่อย ๆ ดูก็ได้',
      'ไม่มีอะไรเร่งด่วน แค่บางอย่างที่ควรดูอีกรอบ', 'ครั้งนี้ทำให้เรียบง่ายไว้ เข้ามาดูได้เมื่ออยากดู',
      'อัปเดตธรรมดา ๆ ลองดูสักนาทีถ้าสนใจ'],
    'Chinese (Simplified)': ['留了几样东西慢慢看', '今天换了个挑法', '不着急，慢慢逛',
      '没什么急事，就是几样值得再看一眼的东西。', '这次做得简单些，想逛的时候进来看看。',
      '一次普通的更新，有兴趣就看一会儿。'],
    'Traditional Chinese (Taiwan)': ['留了幾樣東西慢慢看', '今天換了個挑法', '不急，慢慢逛',
      '沒什麼急事，就是幾樣值得再看一眼的東西。', '這次做得簡單些，想逛的時候進來看看。',
      '一次普通的更新，有興趣就看一會兒。'],
    'Traditional Chinese (Hong Kong)': ['留低咗幾樣嘢慢慢睇', '今日換咗個揀法', '唔急，慢慢睇',
      '冇乜急事，就係幾樣值得再睇一眼嘅嘢。', '今次做得簡單啲，想睇嘅時候入嚟睇下。',
      '一次普通嘅更新，有興趣就睇一陣。'],
    'Frisian': ['Nij ferskynd hjoed', 'In bytsje foar dyn feed', 'Dizze wike fernijd',
      'Wy hawwe dizze wike ús seleksje ferfrische. Sjoch ris as do tiid hast.',
      'Wat lichts foar even tusken troch — besjoch it yn dyn eigen tempo.',
      'In lyts bywurkjen, gjin haast. Nim in kykje wannear do wolst.'],
    'Latin': ['Nova hodie composita', 'Paulum pro indice tuo', 'Haec hebdomas mutata',
      'Delectum nostrum hac hebdomade renovavimus. Inspice cum tibi vacat.',
      'Aliquid leve ad momentum otii — tuo arbitrio percurre.',
      'Parva renovatio, nihil properandum. Vide quando voles.'],
    'Japanese': ['あとで見る用にいくつか', '今日は少し違う選び方', 'ゆっくり見てください',
      '急ぎの用件ではありません。もう一度見る価値のあるものを少しだけ。', '今回はシンプルにしました。気が向いたときにどうぞ。',
      'いつもの更新です。よければ少しだけ覗いてみてください。'],
    'Korean': ['몇 가지는 나중에 보려고', '오늘은 조금 다르게 골랐어요', '천천히 둘러보세요',
      '급한 건 없어요. 한 번 더 볼 만한 것들만 모았습니다.', '이번엔 간단하게 준비했어요. 궁금할 때 들러 보세요.',
      '평범한 업데이트예요. 잠깐 둘러보셔도 좋아요.'],
    'Filipino': ['May itinabi kaming ilan', 'Iba-iba ang pinili ngayon', 'Tingnan nang dahan-dahan',
      'Walang nagmamadali. Ilang bagay lang na sulit tingnan muli.', 'Simple lang ngayon. Dumaan ka kapag gusto mo.',
      'Karaniwang update lang. Tingnan mo sandali kung gusto mo.'],
    'Malay': ['Ada beberapa yang disimpan', 'Hari ini pilih lain sikit', 'Lihat dengan tenang',
      'Tiada yang mendesak. Cuma beberapa perkara yang elok dilihat sekali lagi.', 'Kali ini ringkas sahaja. Singgah bila ada masa.',
      'Kemas kini biasa. Lihat sekejap kalau sudi.'],
    'Urdu': ['کچھ چیزیں بعد کے لیے رکھیں', 'آج قدرے مختلف چنا', 'آرام سے دیکھیں',
      'یہاں کوئی جلدی نہیں۔ بس کچھ چیزیں جو دوبارہ دیکھنے کے قابل ہیں۔', 'اس بار سادہ رکھا ہے۔ دل چاہے تو ایک بار گھوم لیں۔',
      'ایک عام اپ ڈیٹ۔ فرصت ہو تو ایک منٹ دیکھ لیں۔'],
    'Bengali': ['কিছু জিনিস পরে দেখার জন্য', 'আজ একটু অন্যভাবে বাছা', 'ধীরে ধীরে দেখুন',
      'কোনো তাড়া নেই। শুধু কয়েকটি জিনিস যা আরেকবার দেখার মতো।', 'এবার সহজ রাখা হয়েছে। ইচ্ছে হলে ঘুরে দেখুন।',
      'সাধারণ একটি আপডেট। ভালো লাগলে এক মিনিট দেখুন।'],
    'Ukrainian': ['Дещо відклали на потім', 'Сьогодні вибрали інакше', 'Подивіться не кваплячись',
      'Нічого термінового. Лише кілька речей, на які варто глянути ще раз.', 'Цього разу все просто. Завітайте, коли буде настрій.',
      'Звичайне оновлення. Гляньте хвилинку, якщо хочеться.']
  };

  /* —— 长文案库 ——
     一句话的文案看着就像模板，也不利于过审。这里给投放最常用的语言各写 3 段
     完整文案（正文 3 句、150-260 字）+ 3 条标题 + 3 条链接描述。
     同一条广告的不同语言位各取一条，跨广告再换，尽量不撞。
     全部不含价格、促销、联系方式、链接、夸大承诺——只写「慢一点也没关系」这类中性内容。 */
  var LONG_COPY = {
    'English': {
      titles: ['A slow read for a quiet minute', 'Set aside for later, no rush', 'A few notes worth your time'],
      bodies: [
        'We keep a small collection here for people who like to read at their own pace. There is nothing to sign up for and nothing to buy, just a few things we found interesting this week. Take a look when you have a quiet minute, and come back whenever you feel like it.',
        'Some afternoons are better spent reading than scrolling. This page is a short collection of notes and small observations we set aside during the week. Read one, read all of them, or close the tab and come back tomorrow; it will still be here.',
        'If you have a minute, this is a calm place to spend it. We wrote down a few thoughts, kept the layout simple, and left out everything that usually gets in the way. Nothing here expires, so there is no reason to hurry.'
      ],
      descs: ['Worth a quiet minute.', 'Read at your own pace.', 'A few notes, no rush.']
    },
    'Portuguese': {
      titles: ['Leitura calma para um minuto livre', 'Guardado para depois, sem pressa', 'Algumas notas que valem seu tempo'],
      bodies: [
        'Mantemos aqui uma pequena coleção para quem gosta de ler no próprio ritmo. Não há nada para assinar e nada para comprar, só algumas coisas que achamos interessantes esta semana. Dê uma olhada quando tiver um minuto tranquilo e volte quando quiser.',
        'Tem tarde que rende mais lendo do que rolando a tela. Esta página é uma coleção curta de notas e pequenas observações que separamos durante a semana. Leia uma, leia todas, ou feche a aba e volte amanhã: vai continuar aqui.',
        'Se você tem um minuto, este é um lugar calmo para passar ele. Anotamos algumas ideias, mantivemos o layout simples e tiramos tudo o que costuma atrapalhar. Nada aqui expira, então não precisa ter pressa.'
      ],
      descs: ['Vale um minuto tranquilo.', 'Leia no seu ritmo.', 'Algumas notas, sem pressa.']
    },
    'Spanish': {
      titles: ['Una lectura tranquila para un minuto libre', 'Guardado para después, sin prisa', 'Algunas notas que valen tu tiempo'],
      bodies: [
        'Guardamos aquí algunos textos para quien prefiere leer a su propio ritmo. No hay nada que contratar ni comprar: solo unas cuantas cosas que nos parecieron interesantes esta semana. Pásate cuando tengas un minuto tranquilo y vuelve cuando quieras.',
        'Hay tardes que se aprovechan mejor leyendo que deslizando la pantalla. Esta página reúne notas breves y pequeñas observaciones de la semana. Lee una, léelas todas, o cierra la pestaña y vuelve mañana: todo seguirá aquí.',
        'Si te sobra un minuto, este es un lugar tranquilo para pasarlo. Escribimos algunas ideas, mantuvimos el diseño sencillo y quitamos todo lo que suele estorbar. Nada caduca, así que no hay motivo para apurarse.'
      ],
      descs: ['Vale un minuto tranquilo.', 'Lee a tu ritmo.', 'Algunas notas, sin prisa.']
    },
    'German': {
      titles: ['Ruhige Lektüre für eine freie Minute', 'Für später beiseitegelegt, ohne Eile', 'Ein paar Notizen, die sich lohnen'],
      bodies: [
        'Wir sammeln hier ein paar Texte für alle, die in ihrem eigenen Tempo lesen möchten. Es gibt nichts zu abonnieren und nichts zu kaufen, nur ein paar Dinge, die uns diese Woche interessant erschienen. Schau vorbei, wenn du eine ruhige Minute hast, und komm zurück, wann immer du magst.',
        'Manche Nachmittage verbringt man besser mit Lesen als mit Scrollen. Diese Seite ist eine kurze Sammlung von Notizen und kleinen Beobachtungen aus der Woche. Lies eine, lies alle oder schließe den Tab und komm morgen wieder: es bleibt alles hier.',
        'Wenn du eine Minute übrig hast, ist das ein ruhiger Ort dafür. Wir haben ein paar Gedanken aufgeschrieben, das Layout schlicht gehalten und alles weggelassen, was sonst im Weg steht. Nichts läuft ab, also besteht kein Grund zur Eile.'
      ],
      descs: ['Eine ruhige Minute wert.', 'Lies in deinem Tempo.', 'Ein paar Notizen, ohne Eile.']
    },
    'French': {
      titles: ['Une lecture tranquille pour une minute libre', 'Mis de côté, sans aucune urgence', 'Quelques notes qui valent le détour'],
      bodies: [
        'Nous gardons ici quelques textes pour ceux qui aiment lire à leur rythme. Rien à souscrire, rien à acheter, seulement quelques choses qui nous ont paru intéressantes cette semaine. Passez quand vous avez une minute tranquille, et revenez quand vous voulez.',
        'Certains après-midi se passent mieux à lire qu’à faire défiler l’écran. Cette page réunit des notes courtes et quelques observations glanées pendant la semaine. Lisez-en une, lisez-les toutes, ou fermez l’onglet et revenez demain : tout restera là.',
        'Si vous avez une minute, c’est un endroit calme pour la passer. Nous avons écrit quelques réflexions, gardé une mise en page simple et retiré tout ce qui gêne d’habitude. Rien n’expire, il n’y a donc aucune raison de se presser.'
      ],
      descs: ['Vaut une minute tranquille.', 'À lire à votre rythme.', 'Quelques notes, sans hâte.']
    },
    'Italian': {
      titles: ['Una lettura tranquilla per un minuto libero', 'Messo da parte, senza fretta', 'Alcune note che meritano tempo'],
      bodies: [
        'Teniamo qui alcuni testi per chi ama leggere con i propri tempi. Non c’è nulla da attivare e nulla da comprare, solo qualche cosa che questa settimana ci è sembrata interessante. Passa quando hai un minuto tranquillo e torna quando vuoi.',
        'Certi pomeriggi si passano meglio leggendo che scorrendo lo schermo. Questa pagina raccoglie note brevi e piccole osservazioni della settimana. Leggine una, leggile tutte, oppure chiudi la scheda e torna domani: resterà tutto qui.',
        'Se hai un minuto, questo è un posto tranquillo dove passarlo. Abbiamo scritto qualche pensiero, tenuto il layout semplice e tolto tutto ciò che di solito dà fastidio. Niente scade, quindi non c’è motivo di correre.'
      ],
      descs: ['Vale un minuto tranquillo.', 'Leggi con i tuoi tempi.', 'Alcune note, senza fretta.']
    },
    'Dutch': {
      titles: ['Rustig lezen in een vrije minuut', 'Bewaard voor later, zonder haast', 'Een paar notities die de moeite waard zijn'],
      bodies: [
        'We bewaren hier een paar teksten voor wie graag in eigen tempo leest. Je hoeft je niet aan te melden en niets te kopen, alleen een paar dingen die ons deze week interessant leken. Kijk eens rond wanneer je een rustige minuut hebt, en kom terug wanneer je wilt.',
        'Sommige middagen zijn beter besteed aan lezen dan aan scrollen. Deze pagina is een korte verzameling notities en kleine observaties van de afgelopen week. Lees er één, lees ze allemaal, of sluit het tabblad en kom morgen terug: alles blijft staan.',
        'Heb je een minuut over, dan is dit een rustige plek om die door te brengen. We schreven een paar gedachten op, hielden de opmaak eenvoudig en lieten weg wat meestal in de weg zit. Niets verloopt, dus haast is nergens voor nodig.'
      ],
      descs: ['Een rustige minuut waard.', 'Lees in je eigen tempo.', 'Een paar notities, zonder haast.']
    },
    'Polish': {
      titles: ['Spokojna lektura na wolną chwilę', 'Odłożone na później, bez pośpiechu', 'Kilka notatek, które warto przeczytać'],
      bodies: [
        'Zbieramy tu kilka tekstów dla osób, które lubią czytać we własnym tempie. Nie trzeba się rejestrować ani nic kupować, to tylko kilka rzeczy, które w tym tygodniu wydały nam się ciekawe. Zajrzyj, gdy znajdziesz wolną chwilę, i wróć, kiedy zechcesz.',
        'Są wieczory, które lepiej spędzić na czytaniu niż na przewijaniu. Ta strona to krótki zbiór notatek i drobnych obserwacji z całego tygodnia. Przeczytaj jedną, przeczytaj wszystkie albo zamknij kartę i wróć jutro: wszystko tu zostanie.',
        'Jeśli masz minutę, to spokojne miejsce, żeby ją spędzić. Zapisaliśmy kilka myśli, zostawiliśmy prosty układ i usunęliśmy to, co zwykle przeszkadza. Nic nie wygasa, więc nie ma po co się spieszyć.'
      ],
      descs: ['Warto poświęcić minutę.', 'Czytaj we własnym tempie.', 'Kilka notatek, bez pośpiechu.']
    },
    'Russian': {
      titles: ['Неспешное чтение на свободную минуту', 'Отложено на потом, без спешки', 'Несколько заметок, которые стоит прочитать'],
      bodies: [
        'Здесь собрано несколько текстов для тех, кто любит читать в своём темпе. Регистрация и покупки не нужны, только несколько вещей, которые показались нам интересными на этой неделе. Загляните, когда будет свободная минута, и возвращайтесь, когда захочется.',
        'Иногда вечер лучше провести за чтением, чем за бесконечной лентой. На этой странице короткие заметки и мысли, собранные за неделю. Прочитайте одну, прочитайте все или закройте вкладку и вернитесь завтра: всё останется на месте.',
        'Если у вас есть минута, здесь можно провести её спокойно. Мы записали несколько мыслей, оставили простую вёрстку и убрали всё, что обычно мешает. Сроков нет, поэтому спешить некуда.'
      ],
      descs: ['Стоит свободной минуты.', 'Читайте в своём темпе.', 'Несколько заметок, без спешки.']
    },
    'Turkish': {
      titles: ['Boş bir dakika için sakin bir okuma', 'Sonrası için ayrıldı, acele yok', 'Okumaya değer birkaç not'],
      bodies: [
        'Kendi hızında okumayı sevenler için burada birkaç yazı tutuyoruz. Kayıt da yok, satın alma da; sadece bu hafta ilgimizi çeken birkaç şey. Boş bir dakikan olduğunda göz at, canın istediğinde geri dön.',
        'Bazı akşamlar kaydırmak yerine okumak daha iyi geçer. Bu sayfa, hafta boyunca biriktirdiğimiz kısa notlar ve küçük gözlemlerden oluşuyor. Birini oku, hepsini oku ya da sekmeyi kapat yarın gel: hepsi burada kalır.',
        'Bir dakikan varsa burada sakince geçirebilirsin. Birkaç düşünce yazdık, düzeni sade tuttuk ve genelde yol kapatan ne varsa çıkardık. Süresi dolmuyor, yani acele etmene gerek yok.'
      ],
      descs: ['Bir dakikaya değer.', 'Kendi hızında oku.', 'Birkaç not, acele yok.']
    },
    'Arabic': {
      titles: ['قراءة هادئة لدقيقة فارغة', 'محفوظ لوقت لاحق، دون عجلة', 'بعض الملاحظات التي تستحق وقتك'],
      bodies: [
        'نجمع هنا بعض النصوص لمن يحب القراءة على طريقته. لا تسجيل ولا شراء، فقط أشياء قليلة وجدناها مثيرة للاهتمام هذا الأسبوع. ألقِ نظرة عندما تجد دقيقة هادئة، وعد متى شئت.',
        'بعض الأمسيات أفضل للقراءة من التمرير الطويل. هذه الصفحة مجموعة قصيرة من الملاحظات والأفكار التي جمعناها خلال الأسبوع. اقرأ واحدة أو كلها، أو أغلق الصفحة وعد غدًا، كل شيء سيبقى هنا.',
        'إذا كانت لديك دقيقة، فهذا مكان هادئ لقضائها. كتبنا بعض الأفكار، وأبقينا التنسيق بسيطًا، وأزلنا كل ما يعطّل عادة. لا شيء ينتهي، لذا لا داعي للاستعجال.'
      ],
      descs: ['تستحق دقيقة هادئة.', 'اقرأ على راحتك.', 'ملاحظات قليلة، بلا عجلة.']
    },
    'Hindi': {
      titles: ['खाली मिनट के लिए शांत पढ़ाई', 'बाद के लिए रखा, जल्दी नहीं', 'कुछ बातें जो पढ़ने लायक हैं'],
      bodies: [
        'यहाँ हम उन लोगों के लिए कुछ लेख रखते हैं जिन्हें अपनी गति से पढ़ना पसंद है। न किसी साइन-अप की ज़रूरत है, न कुछ खरीदना है, बस इस हफ़्ते की कुछ बातें जो हमें दिलचस्प लगीं। खाली मिनट मिले तो देख लीजिए, और मन करे तो फिर आ जाइए।',
        'कुछ शामें स्क्रॉल करने से बेहतर पढ़ने में बीतती हैं। यह पेज हफ़्ते भर की छोटी नोट्स और टिप्पणियों का संग्रह है। एक पढ़िए, सब पढ़िए, या बंद करके कल लौट आइए, सब यहीं रहेगा।',
        'अगर एक मिनट है, तो यह शांति से बिताने की जगह है। हमने कुछ बातें लिखीं, लेआउट सरल रखा और जो आम तौर पर रास्ता रोकता है उसे हटा दिया। कोई समय-सीमा नहीं है, इसलिए जल्दी की ज़रूरत नहीं।'
      ],
      descs: ['एक शांत मिनट के लायक।', 'अपनी गति से पढ़िए।', 'कुछ नोट्स, जल्दी नहीं।']
    },
    'Indonesian': {
      titles: ['Bacaan tenang untuk satu menit luang', 'Disimpan untuk nanti, tanpa buru-buru', 'Beberapa catatan yang layak dibaca'],
      bodies: [
        'Kami menyimpan beberapa tulisan di sini untuk yang suka membaca dengan tempo sendiri. Tidak perlu mendaftar dan tidak ada yang dibeli, hanya beberapa hal yang menurut kami menarik minggu ini. Lihatlah saat ada waktu luang, dan kembali kapan pun.',
        'Ada sore yang lebih baik dilewati dengan membaca daripada menggulir layar. Halaman ini berisi catatan pendek dan pengamatan kecil yang kami kumpulkan sepanjang minggu. Baca satu, baca semua, atau tutup tabnya dan kembali besok: semuanya tetap di sini.',
        'Kalau punya satu menit, ini tempat yang tenang untuk menghabiskannya. Kami menulis beberapa pikiran, menjaga tata letaknya sederhana, dan membuang hal-hal yang biasanya mengganggu. Tidak ada yang kedaluwarsa, jadi tidak perlu terburu-buru.'
      ],
      descs: ['Layak satu menit tenang.', 'Baca sesuai tempo Anda.', 'Beberapa catatan, tanpa buru-buru.']
    },
    'Vietnamese': {
      titles: ['Một phút đọc chậm', 'Để dành cho lúc rảnh, không vội', 'Vài ghi chú đáng đọc'],
      bodies: [
        'Chúng tôi để lại vài bài viết ở đây cho những ai thích đọc theo nhịp của mình. Không cần đăng ký, cũng không phải mua gì, chỉ là vài điều chúng tôi thấy thú vị trong tuần. Ghé xem khi có một phút yên tĩnh, và quay lại bất cứ khi nào bạn muốn.',
        'Có những buổi chiều đọc một chút sẽ dễ chịu hơn là lướt mãi. Trang này là tập ghi chú ngắn và vài quan sát nhỏ trong tuần. Đọc một cái, đọc hết, hay đóng tab rồi mai quay lại: mọi thứ vẫn ở đây.',
        'Nếu bạn có một phút, đây là chỗ yên tĩnh để dùng nó. Chúng tôi viết vài suy nghĩ, giữ bố cục đơn giản và bỏ đi những thứ thường làm vướng mắt. Không có hạn, nên không cần gấp.'
      ],
      descs: ['Đáng một phút yên tĩnh.', 'Đọc theo nhịp của bạn.', 'Vài ghi chú, không vội.']
    },
    'Thai': {
      titles: ['อ่านช้า ๆ สักหนึ่งนาที', 'เก็บไว้ดูทีหลัง ไม่ต้องรีบ', 'บันทึกสั้น ๆ ที่น่าอ่าน'],
      bodies: [
        'เรารวบรวมข้อความเล็ก ๆ ไว้ที่นี่สำหรับคนที่ชอบอ่านตามจังหวะของตัวเอง ไม่ต้องสมัครสมาชิกและไม่มีอะไรต้องซื้อ มีแค่ไม่กี่เรื่องที่เราคิดว่าน่าสนใจในสัปดาห์นี้ แวะมาดูเมื่อมีเวลาว่าง แล้วกลับมาใหม่เมื่ออยากดู',
        'บางบ่ายอ่านอะไรสักหน่อยดีกว่าเลื่อนหน้าจอไปเรื่อย ๆ หน้านี้เป็นบันทึกสั้น ๆ และข้อสังเกตเล็ก ๆ ที่เก็บไว้ตลอดสัปดาห์ จะอ่านอันเดียว อ่านทั้งหมด หรือปิดแท็บแล้วมาดูพรุ่งนี้ก็ได้ ทุกอย่างยังอยู่ตรงนี้',
        'ถ้ามีเวลาสักหนึ่งนาที ที่นี่เป็นที่เงียบ ๆ สำหรับใช้นาทีนั้น เราเขียนความคิดไว้ไม่กี่ข้อ จัดหน้าให้เรียบง่าย และตัดสิ่งที่ไม่จำเป็นออก ไม่มีอะไรหมดอายุ จึงไม่ต้องรีบ'
      ],
      descs: ['คุ้มกับหนึ่งนาทีที่เงียบ ๆ', 'อ่านตามจังหวะของคุณ', 'บันทึกสั้น ๆ ไม่ต้องรีบ']
    },
    'Japanese': {
      titles: ['少しだけ、ゆっくり読む時間', 'あとで読むために置いておきます', '読む価値のある短いメモ'],
      bodies: [
        'ゆっくり読みたい人のために、いくつかの文章をここに置いています。登録も購入も必要ありません。今週見つけた、少し気になったことをまとめただけです。時間のあるときにのぞいてみてください。',
        'スクロールを続けるより、少し読むほうがいい午後もあります。このページには、今週ためた短いメモと考えたことを並べました。一つだけ読んでも、全部読んでも、閉じて明日来ても構いません。',
        '一分だけあれば、ここは静かな場所になります。いくつかの文章を書き、余計なものは置かず、読みやすい形にしました。期限はありませんから、急ぐ必要はありません。'
      ],
      descs: ['一分だけ、どうぞ。', '自分のペースで。', '短いメモを少し。']
    },
    'Korean': {
      titles: ['잠깐, 천천히 읽어보세요', '나중에 보려고 남겨둔 글', '읽을 만한 짧은 기록'],
      bodies: [
        '천천히 읽고 싶은 분들을 위해 몇 편의 글을 모아 두었습니다. 가입도, 결제도 없습니다. 이번 주에 조금 흥미로웠던 것들을 정리했을 뿐입니다. 시간이 날 때 한 번 들러 주세요.',
        '스크롤을 계속 내리는 대신 무언가를 읽는 편이 나은 오후도 있습니다. 이 페이지에는 이번 주에 모은 짧은 메모와 생각들을 담았습니다. 하나만 읽어도, 전부 읽어도, 닫아 두고 내일 다시 와도 괜찮습니다.',
        '일 분이 있다면 여기서 잠깐 쉬어 가세요. 몇 가지 글을 적어 두고, 군더더기를 덜어내고, 읽기 편한 모양으로 정리했습니다. 기한이 있는 것도 아니니 서두를 이유는 없습니다.'
      ],
      descs: ['일 분이면 충분합니다.', '편한 속도로.', '짧은 기록 몇 가지.']
    },
    'Chinese (Simplified)': {
      titles: ['留一会儿慢慢看', '不急，先放着', '几条值得读的笔记'],
      bodies: [
        '把几样东西放在这里，给愿意慢慢看的人。没有什么要注册，也没有什么要买，只是这周觉得有意思的几件小事。有空的时候翻一翻，想起来了再回来看看。',
        '有些下午用来读点什么，比一直往下滑要好。这一页是这周攒下的一点笔记和随手记下的念头，读一条也行，全读完也行，关掉明天再来也行。',
        '如果正好有一分钟，这里算是个安静的地方。我们写了几段话，版面留得干净，把平常挡路的东西都去掉了。它不会过期，所以不用赶时间。'
      ],
      descs: ['值得花一分钟。', '按自己的节奏读。', '几条笔记，不着急。']
    },
    'Traditional Chinese (Taiwan)': {
      titles: ['留一點時間慢慢讀', '不急，先放著', '幾則值得讀的筆記'],
      bodies: [
        '把幾樣東西放在這裡，給願意慢慢看的人。沒有什麼要註冊，也沒有什麼要買，只是這週覺得有意思的幾件小事。有空的時候翻一翻，想起來再回來看看。',
        '有些下午用來讀點什麼，比一直往下滑要好。這一頁是這週攢下的一點筆記和隨手記下的念頭，讀一則也行，全部讀完也行，關掉明天再來也行。',
        '如果正好有一分鐘，這裡算是個安靜的地方。我們寫了幾段話，版面留得乾淨，把平常擋路的東西都去掉了。它不會過期，所以不用趕時間。'
      ],
      descs: ['值得花一分鐘。', '按自己的節奏讀。', '幾則筆記，不著急。']
    },
    'Traditional Chinese (Hong Kong)': {
      titles: ['留低一陣慢慢睇', '唔急，擺住先', '幾則值得睇嘅筆記'],
      bodies: [
        '擺咗幾樣嘢喺度，畀想慢慢睇嘅人。唔使登記，亦都冇嘢要買，只係今個禮拜覺得得意嘅幾件小事。得閒就翻一翻，諗起再返嚟睇。',
        '有啲下晝用嚟睇吓嘢，好過一直向下滑。呢一頁係今個禮拜儲落嘅筆記同隨手寫低嘅念頭，睇一則得，全部睇完都得，熄咗聽日再嚟都得。',
        '如果啱啱有一分鐘，呢度算係個安靜嘅地方。我哋寫咗幾段字，版面留得乾淨，將平時阻住嘅嘢都拎走咗。佢唔會過期，所以唔使趕。'
      ],
      descs: ['值得花一分鐘。', '按自己節奏睇。', '幾則筆記，唔急。']
    }
  };

  /* —— 补齐句：给没有手写长文案的语言再加一句收尾 ——
     这些语言的主库只有 2 句，拼起来刚过一百字，还是像两句话的便签。
     各加一句「不着急、随便看」的收尾，凑成三段，长度和节奏更接近正常页面文案。 */
  var LONG_TAIL = {
    'Afrikaans': 'Hier is niks om te koop nie en geen sperdatum nie — kom gerus in wanneer dit jou pas.',
    'Albanian': 'Këtu nuk ka asgjë për të blerë dhe as afat — hyr sa herë të duash.',
    'Armenian': 'Այստեղ գնելու բան չկա և ժամկետ էլ չկա՝ մտիր երբ հարմար է։',
    'Azerbaijani': 'Burada almağa heç nə yoxdur və son tarix də yoxdur — nə vaxt rahatdırsa, gəl.',
    'Basque': 'Hemen ez dago ezer erosteko eta ez dago eperik — sartu nahi duzunean.',
    'Belarusian': 'Тут няма чаго купляць і няма тэрміну — заходзьце, калі зручна.',
    'Bosnian': 'Ovdje nema ništa za kupiti ni rokova — svrati kad ti odgovara.',
    'Bulgarian': 'Тук няма какво да се купува и няма краен срок — отбий се, когато ти е удобно.',
    'Catalan': 'Aquí no hi ha res a comprar ni cap termini: entra quan et vagi bé.',
    'Croatian': 'Ovdje nema ništa za kupiti ni rokova — navrati kad ti odgovara.',
    'Czech': 'Tady se nic neprodává a žádný termín neplatí — zastav se, kdy se ti to hodí.',
    'Danish': 'Her er der intet at købe og ingen frist — kig forbi, når det passer dig.',
    'Esperanto': 'Ĉi tie estas nenio aĉetebla kaj neniu limdato — eniru kiam konvenas al vi.',
    'Estonian': 'Siin pole midagi osta ega mingit tähtaega — piilu sisse, kui sobib.',
    'Finnish': 'Täällä ei ole mitään ostettavaa eikä määräaikaa — poikkea, kun sinulle sopii.',
    'Georgian': 'აქ არაფერია საყიდი და ვადაც არ არის — შემოდი, როცა მოგესიამოვნება.',
    'Greek': 'Εδώ δεν υπάρχει τίποτα να αγοράσεις ούτε κάποια προθεσμία — πέρνα όποτε σε βολεύει.',
    'Hebrew': 'אין כאן מה לקנות ואין תאריך תפוגה — היכנס מתי שנוח לך.',
    'Hungarian': 'Itt nincs mit megvenni és határidő sincs — nézz be, amikor jólesik.',
    'Icelandic': 'Hér er ekkert til að kaupa og enginn frestur — kíktu við þegar hentar.',
    'Irish': 'Níl aon rud le ceannach anseo agus níl aon spriocdháta ann — tar isteach nuair a oireann sé duit.',
    'Kazakh': 'Мұнда сатып алатын ештеңе жоқ, мерзімі де жоқ — қалаған кезде кіріңіз.',
    'Kurdish (Kurmanji)': 'Li vir tiştek ji bo kirînê tune û muhlet jî tune — her demê ku te xweş tê, were.',
    'Latvian': 'Šeit nav nekā pērkama un nav termiņa — ieskaties, kad tev ērti.',
    'Lithuanian': 'Čia nėra ko pirkti ir jokio termino — užeik, kai tau patogu.',
    'Macedonian': 'Овде нема што да се купи и нема рок — наврати кога ти одговара.',
    'Malayalam': 'ഇവിടെ വാങ്ങാൻ ഒന്നുമില്ല, സമയപരിധിയുമില്ല — തോന്നുമ്പോൾ കയറി വരൂ.',
    'Marathi': 'इथे खरेदी करण्यासारखे काही नाही आणि मुदतही नाही — सोयीचे वाटेल तेव्हा या.',
    'Nepali': 'यहाँ किन्न केही छैन र म्याद पनि छैन — सजिलो लागेको बेला आउनुहोस्।',
    'Norwegian': 'Her er det ingenting å kjøpe og ingen frist — stikk innom når det passer deg.',
    'Persian': 'اینجا چیزی برای خریدن و هیچ مهلتی نیست — هر وقت راحت بودید سر بزنید.',
    'Romanian': 'Aici nu e nimic de cumpărat și nici un termen — treci pe aici când îți convine.',
    'Serbian': 'Овде нема шта да се купи и нема рока — сврати кад ти одговара.',
    'Slovak': 'Tu sa nič nepredáva a žiadny termín neplatí — zastav sa, keď ti to vyhovuje.',
    'Slovenian': 'Tu ni ničesar za kupiti in nobenega roka — oglasi se, ko ti ustreza.',
    'Swahili': 'Hakuna cha kununua hapa na hakuna muda wa mwisho — pita upendavyo.',
    'Swedish': 'Här finns inget att köpa och ingen tidsgräns — titta in när det passar dig.',
    'Tamil': 'இங்கே வாங்க எதுவும் இல்லை, காலக்கெடுவும் இல்லை — வசதியான போது வாருங்கள்.',
    'Welsh': 'Does dim byd i’w brynu yma a dim dyddiad cau — galw heibio pan fydd yn gyfleus.',
    /* 中日韩手写正文只有 60-90 字，补两句收尾把节奏拉开 */
    'Chinese (Simplified)': '这里没有要买的东西，也没有截止日期，想读的时候读一段，累了就先放下，过几天再回来看看，它一直都在。',
    'Traditional Chinese (Taiwan)': '這裡沒有要買的東西，也沒有截止日期，想讀的時候讀一段，累了就先放下，過幾天再回來看看，它一直都在。',
    'Traditional Chinese (Hong Kong)': '呢度冇嘢要買，亦都冇截止日期，想睇嘅時候睇一段，攰就先放低，過幾日再返嚟睇，佢一直都喺度。',
    'Japanese': 'ここに買うものも、期限もありません。読みたいときに少しずつ読んで、疲れたら閉じて、また数日後にのぞいてみてください。',
    'Korean': '여기엔 살 것도, 마감도 없습니다. 읽고 싶을 때 조금씩 읽고, 지치면 잠시 닫아 두었다가 며칠 뒤에 다시 들러 주세요.'
  };

  function tailFor(lang) {
    if (LONG_TAIL[lang]) return LONG_TAIL[lang];
    var keys = Object.keys(LONG_TAIL);
    for (var i = 0; i < keys.length; i++) {
      if (normLang(keys[i]) === normLang(lang)) return LONG_TAIL[keys[i]];
    }
    return null;
  }

  /* 中文/日文/韩文句子之间不加空格 */
  var CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;
  function joinSentences(a, b) {
    if (!a) return b || '';
    if (!b) return a;
    return CJK_RE.test(a.slice(-1)) || CJK_RE.test(b.charAt(0)) ? a + b : a + ' ' + b;
  }

  /* 取正文开头一到两句：凑够 min 字就停，最多 max 字，结尾不带标点残渣 */
  function firstSentences(text, min, max) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return '';
    var out = '';
    var re = /[^.!?。！？；;\n]+[.!?。！？；;]?/g;
    var m;
    while ((m = re.exec(s))) {
      var piece = m[0].trim();
      if (!piece) continue;
      out = out ? joinSentences(out, piece) : piece;
      if (out.length >= min) break;
    }
    if (!out) out = s;
    if (out.length > max) {
      var cut = out.slice(0, max);
      var sp = Math.max(cut.lastIndexOf(' '), cut.lastIndexOf('，'), cut.lastIndexOf('、'));
      out = (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,，、:：;；\-–—]+$/, '');
    }
    return out;
  }

  /* 说明（链接描述）：不从正文里截。截出来永远是正文开头，Ads Manager 里正文和
     说明并排看着就是复读——老大两次截图都是这个毛病。优先用「没进正文的句子」
     另拼一段；句子都被正文用光了，就从正文中段截一块（既不是开头也不是结尾）。
     spare = 可用的其它句子，startAt 换个起点让不同语言的说明也不撞。 */
  function descFor(body, spare, cjk, startAt) {
    var target = cjk ? 130 : 220;
    var out = '';
    var list = spare || [];
    var n = list.length;
    if (n) {
      var s0 = Math.abs(parseInt(startAt, 10) || 0) % n;
      for (var i = 0; i < n && out.length < target; i++) {
        out = joinSentences(out, list[(s0 + i) % n]);
      }
    }
    if (out && body.indexOf(out) === 0) out = '';
    /* 只拼到一句十几字的碎片也算不合格——宁可走下面的中段兜底 */
    if (out && out.length < (cjk ? 40 : 70)) out = '';
    if (!out && body.length >= (cjk ? 80 : 140)) {
      var from = Math.floor(body.length * 0.35);
      out = body.slice(from, from + target);
      if (out && !cjk) {
        var sp = out.indexOf(' ');
        if (sp > 0) out = out.slice(sp + 1);
      }
    }
    if (!out) {
      var keep = cjk ? 110 : 180;
      var usable = Math.min(keep, Math.floor(body.length * 0.6));
      var cut = usable >= 30 ? body.slice(-usable) : '';
      if (cut && !cjk) {
        var sp2 = cut.indexOf(' ');
        if (sp2 > 0) cut = cut.slice(sp2 + 1);
      }
      out = cut;
    }
    if (out && body.indexOf(out) === 0) out = '';
    return out ? clipCopy(out, cjk ? 160 : 260) : '';
  }

  function longFor(lang) {
    if (LONG_COPY[lang]) return LONG_COPY[lang];
    var keys = Object.keys(LONG_COPY);
    for (var i = 0; i < keys.length; i++) {
      if (normLang(keys[i]) === normLang(lang)) return LONG_COPY[keys[i]];
    }
    return null;
  }

  Object.keys(EXTRA_COPY).forEach(function (lang) {
    var base = GENERIC_COPY[lang];
    if (!base) return;
    var arr = EXTRA_COPY[lang];
    for (var i = 0; i < 3; i++) if (arr[i]) base.titles.push(arr[i]);
    for (var j = 3; j < 6; j++) if (arr[j]) base.bodies.push(arr[j]);
  });

  function makeRng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* 一个语言的内置文案：标题/正文/链接描述各随机取一条，同一个 seed + 语言总是同一组 */
  function offlineCopyFor(lang, seed) {
    var long = longFor(lang);
    var tpl = long || GENERIC_COPY[lang];
    if (!tpl) {
      // 大小写/空格不同也算命中
      var keys = Object.keys(GENERIC_COPY);
      for (var i = 0; i < keys.length; i++) {
        if (normLang(keys[i]) === normLang(lang)) { tpl = GENERIC_COPY[keys[i]]; break; }
      }
    }
    if (!tpl) return null;
    var rng = makeRng(hashCode(String(seed >>> 0) + '\u0001' + normLang(lang)));
    var titles = tpl.titles || [];
    var bodies = tpl.bodies || [];
    if (!titles.length || !bodies.length) return null;
    /* 标题池：手写长文案的 3 条 + 主库的 6 条，合起来轮换才不容易撞 */
    var titlePool = titles.slice();
    if (long && GENERIC_COPY[lang] && GENERIC_COPY[lang].titles) {
      GENERIC_COPY[lang].titles.forEach(function (s) { if (titlePool.indexOf(s) < 0) titlePool.push(s); });
    }
    var ti = Math.floor(rng() * titlePool.length);
    var bi = Math.floor(rng() * bodies.length);

    /* 正文：把该语言所有句子打散重排，再按长度凑够一段。
       手写长文案的段落本来就是「各自独立的句子」，换顺序不影响通顺；
       这样 9-12 句能组出的正文远多于 3 段，56 条广告也不至于三句轮着印。
       一句话的正文最容易被打成低质模板，所以目标长度按「拉丁 150 字 / 中日韩 110 字」。 */
    var srcBodies = long ? long.bodies.concat(bodies) : bodies;
    var sentences = [];
    srcBodies.forEach(function (para) {
      var re = /[^.!?。！？；;\n]+[.!?。！？；;]?/g;
      var m;
      while ((m = re.exec(String(para)))) {
        var piece = m[0].trim();
        if (piece && sentences.indexOf(piece) < 0) sentences.push(piece);
      }
    });
    var tail = tailFor(lang);
    if (tail && sentences.indexOf(tail) < 0) sentences.push(tail);
    if (!sentences.length) return null;
    /* 句序洗牌：同一个 seed + 语言永远得到同一段，换行号就换一段 */
    for (var sI = sentences.length - 1; sI > 0; sI--) {
      var j = Math.floor(rng() * (sI + 1));
      var tmp = sentences[sI]; sentences[sI] = sentences[j]; sentences[j] = tmp;
    }
    var cjk = CJK_RE.test(sentences[0]);
    /* 正文铺长一点：老大要的是「文案和描述都是长文案，标题可以短」。
       中文铺到 220 字、拉丁 380 字符，链接描述跟着拉长，标题仍压到 40 以内。 */
    var target = cjk ? 220 : 380;
    var body = '';
    for (var k = 0; k < sentences.length; k++) {
      body = joinSentences(body, sentences[k]);
      if (body.length >= target && k >= 1) break;
    }
    if (!body) body = sentences[0];

    /* 链接描述（说明）：用 descFor 统一处理，绝不从正文开头截。 */
    var rest = sentences.filter(function (x) { return body.indexOf(x) < 0; });
    var desc = descFor(body, rest, cjk, 0);
    return {
      title: titlePool[ti],
      body: body,
      desc: desc
    };
  }

  /* 内置库能覆盖的语言（给 UI 显示「离线可生成 N 种」） */
  function copyLangs() {
    return Object.keys(GENERIC_COPY);
  }

  /* 整池生成一份离线文案表：{ 语言: {title, body} }，覆盖不到的语言不进表 */
  function buildOfflineCopy(langs, seed) {
    var map = {};
    var missing = [];
    (langs || []).forEach(function (lang) {
      var c = offlineCopyFor(lang, seed);
      if (c) map[lang] = c;
      else missing.push(lang);
    });
    return { map: map, missing: missing };
  }

  /* —— 文案源网站：抓页面/接口，切句子，洗掉带商业气息的 —— */

  /* 默认源：一言 + quotable（这两条是老默认，只用来做老存档迁移）+ 今日诗词 + AdviceSlip */
  var COPY_SOURCE_DEFAULT = [
    'https://v1.hitokoto.cn/?encode=json',
    'https://api.quotable.io/random',
    'https://v1.jinrishici.com/all.json',
    'https://api.adviceslip.com/advice'
  ].join('\n');

  /* 上一版只有这两条。老存档里的地址列表如果全是这两条（或其中一部分），
     说明用户从没自己加过源，迁移时直接换成新的四条，而不是把它当自定义配置锁住 */
  var COPY_SOURCE_LEGACY = [
    'https://v1.hitokoto.cn/?encode=json',
    'https://api.quotable.io/random'
  ];

  /* 判断一段地址文本是不是"从没改过"的老默认：非空、且每一行都落在老默认里 */
  function isLegacyCopySource(text) {
    var set = String(text == null ? '' : text).split(/\r?\n/)
      .map(function (s) { return s.trim().toLowerCase(); })
      .filter(function (s) { return s && s.charAt(0) !== '#'; });
    if (!set.length) return false;
    var legacy = {};
    COPY_SOURCE_LEGACY.forEach(function (u) { legacy[u.toLowerCase()] = 1; });
    return set.every(function (u) { return legacy[u] === 1; });
  }

  /* JSON 里优先认这些字段；一个都没有就把所有字符串值兜上来 */
  var TEXT_KEYS = ['hitokoto', 'text', 'content', 'sentence', 'quote', 'title', 'article', 'data', 'result', 'msg',
    /* advice 是 api.adviceslip.com 的正文键；漏了它，walk 一个字符串都收不到，
       整段 {"slip":{"id":98,"advice":"…"}} 会退化成 HTML 分支、被当成一句正文写进广告。 */
    'advice', 'line', 'paragraph', 'passage'];

  /* 这些字段是元数据，不是文案：作者、出处、分类、uuid、时间…… */
  var META_KEYS = {
    from: 1, from_who: 1, fromWho: 1, author: 1, authorname: 1, writer: 1, source: 1, origin: 1,
    category: 1, categories: 1, cat: 1, tag: 1, tags: 1, type: 1, kind: 1, genre: 1, style: 1,
    id: 1, uuid: 1, key: 1, slug: 1, name: 1, nickname: 1, user: 1, username: 1, avatar: 1,
    date: 1, time: 1, created_at: 1, createdAt: 1, updated_at: 1, updatedAt: 1, timestamp: 1,
    status: 1, code: 1, message: 1, error: 1, lang: 1, language: 1, locale: 1, url: 1, link: 1,
    href: 1, image: 1, img: 1, icon: 1, video: 1, length: 1, size: 1, version: 1, api: 1,
    commit: 1, sha: 1, license: 1, email: 1, homepage: 1, repo: 1, copyright: 1, provider: 1
  };

  function decodeEntities(s) {
    return String(s == null ? '' : s)
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&#(\d+);/g, function (m, d) { return String.fromCharCode(parseInt(d, 10)); });
  }

  /* 从任意响应体里抠句子：JSON（对象/数组/嵌套）优先，退化到剥标签后按行/句切 */
  function extractCopyCandidates(text) {
    var raw = String(text == null ? '' : text);
    var items = [];
    var trimmed = raw.trim();
    if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
      var obj = null;
      try { obj = JSON.parse(trimmed); } catch (e) { obj = null; }
      if (obj) {
        (function walk(v, depth) {
          if (v == null || depth > 4) return;
          if (typeof v === 'string') { items.push(v); return; }
          if (Object.prototype.toString.call(v) === '[object Array]') {
            for (var i = 0; i < v.length; i++) walk(v[i], depth + 1);
            return;
          }
          if (typeof v === 'object') {
            TEXT_KEYS.forEach(function (k) { if (typeof v[k] === 'string') items.push(v[k]); });
            Object.keys(v).forEach(function (k) {
              if (TEXT_KEYS.indexOf(k) >= 0) return;
              if (META_KEYS[k]) return;
              var x = v[k];
              /* 只往下钻对象/数组；裸字符串字段是元数据（作者名、分类、uuid…），
                 以前把它们当文案抓进来，才会出现「Joseph Jostar」「古诗文-天气-写风」这种正文 */
              if (x && typeof x === 'object') walk(x, depth + 1);
            });
          }
        })(obj, 0);
        if (items.length) return { items: items, mode: 'json' };
      }
    }
    var html = raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\/(p|div|li|h[1-6]|section|article|tr|td)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
    html = decodeEntities(html);
    html.split(/[\r\n。！？!?；;]+/).forEach(function (line) {
      var s = line.replace(/\s+/g, ' ').trim();
      if (s) items.push(s);
    });
    return { items: items, mode: 'text' };
  }

  /* 洗句子：太长太短、带链接、带数字报价、带 emoji、带推销词的都扔掉 */
  var BAD_WORDS = /(https?:|www\.|\.com|\.cn|\.net|优惠|折扣|价格|免费|领取|下单|购买|报名|咨询|联系|微信|客服|代理|赚钱|收益|稳赚|包赢|开户|充值|返水|促销|限时|抢购|立即|点击|下载|注册|登录|会员|vip|sale|discount|free|buy now|click here|sign up|subscribe|coupon|promo|warranty|earn|income|profit|guarantee)/i;

  function cleanCandidates(items) {
    var seen = Object.create(null);
    var out = [];
    (items || []).forEach(function (s) {
      var t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
      if (!t) return;
      if (t.length < 8 || t.length > 120) return;
      /* 兜底：JSON 片段不是文案。解析失败、或者键名没认出来时，
         整段 {"slip":{"id":98,...}} 会走到这里，长度刚好过关。 */
      if (/^[[{]/.test(t) || /"\s*:/.test(t)) return;
      if (/https?:|www\./i.test(t)) return;
      if (/[\u2600-\u27BF]/.test(t)) return;
      if (/[\uD83C-\uDBFF][\uDC00-\uDFFF]/.test(t)) return;
      if (/\d{3,}|[¥$€£]\s*\d|\d+\s*%/.test(t)) return;
      if (BAD_WORDS.test(t)) return;
      var k = t.toLowerCase();
      if (seen[k]) return;
      seen[k] = 1;
      out.push(t);
    });
    return out;
  }

  /* 标题/正文各自截断，尽量在空格处断，不把标点留在尾巴上 */
  function clipCopy(s, max) {
    var t = String(s == null ? '' : s).trim();
    if (t.length <= max) return t;
    var cut = t.slice(0, max);
    var sp = cut.lastIndexOf(' ');
    if (sp > max * 0.6) cut = cut.slice(0, sp);
    return cut.replace(/[\s,，、:：;；\-–—]+$/, '');
  }

  /* —— 文字系统判定：抓来的句子属于哪种文字，语言位需要哪种文字 ——
     不追求语言学精确，只解决「中文句子冒充缅甸语」这种明显穿帮。 */
  var SCRIPT_RANGES = [
    ['cjk', /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g],       // 汉字 + 日文假名
    ['hangul', /[\u1100-\u11ff\uac00-\ud7af]/g],
    ['thai', /[\u0e00-\u0e7f]/g],
    ['lao', /[\u0e80-\u0eff]/g],
    ['myanmar', /[\u1000-\u109f]/g],
    ['khmer', /[\u1780-\u17ff]/g],
    ['deva', /[\u0900-\u097f]/g],
    ['bengali', /[\u0980-\u09ff]/g],
    ['gurmukhi', /[\u0a00-\u0a7f]/g],
    ['gujarati', /[\u0a80-\u0aff]/g],
    ['tamil', /[\u0b80-\u0bff]/g],
    ['telugu', /[\u0c00-\u0c7f]/g],
    ['kannada', /[\u0c80-\u0cff]/g],
    ['malayalam', /[\u0d00-\u0d7f]/g],
    ['sinhala', /[\u0d80-\u0dff]/g],
    ['arabic', /[\u0600-\u06ff\u0750-\u077f]/g],
    ['hebrew', /[\u0590-\u05ff]/g],
    ['greek', /[\u0370-\u03ff]/g],
    ['cyrillic', /[\u0400-\u04ff]/g],
    ['armenian', /[\u0530-\u058f]/g],
    ['georgian', /[\u10a0-\u10ff]/g],
    ['ethiopic', /[\u1200-\u137f]/g]
  ];
  function textScript(s) {
    var t = String(s == null ? '' : s);
    var best = 'latin', bestN = 0;
    for (var i = 0; i < SCRIPT_RANGES.length; i++) {
      var m = t.match(SCRIPT_RANGES[i][1]);
      var n = m ? m.length : 0;
      if (n > bestN) { bestN = n; best = SCRIPT_RANGES[i][0]; }
    }
    return best;
  }
  /* 语言 → 需要的文字系统。表里没有的一律当拉丁字母（欧洲语种占绝大多数） */
  var SCRIPT_OF_LANG = {
    'Chinese (Simplified)': 'cjk', 'Chinese (Traditional)': 'cjk', 'Chinese': 'cjk',
    'Japanese': 'cjk', 'Korean': 'hangul', 'Thai': 'thai', 'Lao': 'lao',
    'Burmese': 'myanmar', 'Khmer': 'khmer',
    'Hindi': 'deva', 'Marathi': 'deva', 'Nepali': 'deva',
    'Bengali': 'bengali', 'Punjabi': 'gurmukhi', 'Gujarati': 'gujarati',
    'Tamil': 'tamil', 'Telugu': 'telugu', 'Kannada': 'kannada', 'Malayalam': 'malayalam',
    'Sinhala': 'sinhala', 'Arabic': 'arabic', 'Urdu': 'arabic', 'Persian': 'arabic',
    'Pashto': 'arabic', 'Kurdish (Kurmanji)': 'latin', 'Kurdish (Sorani)': 'arabic',
    'Hebrew': 'hebrew', 'Greek': 'greek',
    'Russian': 'cyrillic', 'Ukrainian': 'cyrillic', 'Bulgarian': 'cyrillic',
    'Serbian': 'cyrillic', 'Macedonian': 'cyrillic', 'Kazakh': 'cyrillic',
    'Kyrgyz': 'cyrillic', 'Mongolian': 'cyrillic', 'Belarusian': 'cyrillic',
    'Armenian': 'armenian', 'Georgian': 'georgian', 'Amharic': 'ethiopic'
  };
  function scriptOfLang(lang) {
    var k = String(lang == null ? '' : lang).trim();
    if (SCRIPT_OF_LANG[k]) return SCRIPT_OF_LANG[k];
    var lower = k.toLowerCase();
    var keys = Object.keys(SCRIPT_OF_LANG);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lower) return SCRIPT_OF_LANG[keys[i]];
    }
    return 'latin';
  }

  /* 一堆句子 → 每个语言两条（标题一条、正文一条）。
     关键：按「文字系统」分桶再发。中文句子不会落到缅甸语位，抓来的英文句子也不会冒充阿拉伯语。
     某语种桶里一句都没有 → 记 missing，交给 applyCopy 用内置库补该语种的母语文案。 */
  function buildCopyFromPool(pool, langs, seed) {
    var map = {};
    var missing = [];
    var list = cleanCandidates(pool);
    var want = langs || [];
    if (!list.length) {
      want.forEach(function (l) { missing.push(l); });
      return { map: map, missing: missing, poolSize: 0 };
    }
    var rng = makeRng(hashCode('src\u0001' + (seed >>> 0)));
    var buckets = Object.create(null);
    list.forEach(function (s) {
      var sc = textScript(s);
      (buckets[sc] || (buckets[sc] = [])).push(s);
    });
    Object.keys(buckets).forEach(function (k) {
      var bag = buckets[k];
      for (var i = bag.length - 1; i > 0; i--) {
        var j = Math.floor(rng() * (i + 1));
        var tmp = bag[i]; bag[i] = bag[j]; bag[j] = tmp;
      }
    });
    var cursor = Object.create(null);
    var seenBody = Object.create(null);   // 整个账号级别的去重：不同语言尽量不出同一段
    want.forEach(function (lang) {
      var sc = scriptOfLang(lang);
      var bag = buckets[sc];
      if (!bag || !bag.length) { missing.push(lang); return; }
      var n = bag.length;
      var c = cursor[sc] || 0;
      /* 抓来的都是单句，一段正文得拼长才不像模板：
         中文铺到 220 字、拉丁 380 字符，从不同起点连拼，一个语言出好几个变体。
         末尾再按「已用过的正文」挑一个没用过的，避免整排语言印同一段。 */
      var cjk = CJK_RE.test(bag[0]);
      var target = cjk ? 220 : 380;
      var alts = [];
      var pairs = Math.min(Math.max(3, Math.ceil(n / 2)), 8, n);
      for (var k = 0; k < pairs; k++) {
        var start = (c + k) % n;
        var body = '';
        for (var d = 0; d < n * 2 && body.length < target; d++) {
          body = joinSentences(body, bag[(start + d) % n]);
        }
        alts.push({
          title: clipCopy(bag[start], 40),
          body: body,
          desc: (function () {
            /* 池子里没进这段正文的句子拿来拼说明（descFor 里还有中段兜底）。 */
            var left = [];
            for (var q = 0; q < n; q++) {
              var cand = bag[q];
              if (body.indexOf(cand) < 0 && left.indexOf(cand) < 0) left.push(cand);
            }
            return descFor(body, left, cjk, c + 1);
          })()
        });
      }
      cursor[sc] = c + 1;   // 相邻语言错开一格，别整排印同一句
      var pick = null;
      for (var a = 0; a < alts.length; a++) {
        var sig = alts[a].body.slice(0, 120);
        if (!seenBody[sig]) { pick = alts[a]; seenBody[sig] = 1; break; }
      }
      if (!pick) pick = alts[0];   // 池子太小，变体都用过了，只能重复
      map[lang] = { title: pick.title, body: pick.body, desc: pick.desc, alts: alts };
    });
    return { map: map, missing: missing, poolSize: list.length };
  }

  /* —— 主函数：把文案写进每个语言位 ——
     map = { 语言: {title, body} }；opts = { seed, fallback: true 时缺的语言用内置库兜底 }
     返回 { rows, changed, slotsWritten, missing, warnings, langs } */
  /* 标题是不是这个语言写出来的。
     只判断「一眼就能看出不对」的文字系统：中文位出现纯英文短句（抓来的
     "Sing in the shower." 这种）FB 会判成没翻译，必须换掉；拉丁语系之间
     凭字符看不出来，交给标题池兜底。 */
  function titleFitsLang(lang, title) {
    var t = String(title == null ? '' : title).trim();
    if (!t) return false;
    var L = normLang(lang);
    if (/^Chinese/i.test(L)) return /[\u4e00-\u9fff]/.test(t);
    if (/^Japanese/i.test(L)) return /[\u3040-\u30ff\u4e00-\u9fff]/.test(t);
    if (/^Korean/i.test(L)) return /[\uac00-\ud7af]/.test(t);
    if (/^(Arabic|Persian|Urdu|Pashto|Sorani)/i.test(L)) return /[\u0600-\u06ff]/.test(t);
    if (/^Hebrew/i.test(L)) return /[\u0590-\u05ff]/.test(t);
    if (/^Thai/i.test(L)) return /[\u0e00-\u0e7f]/.test(t);
    if (/^Tamil/i.test(L)) return /[\u0b80-\u0bff]/.test(t);
    if (/^(Hindi|Marathi|Nepali|Bengali|Punjabi|Gujarati|Telugu|Kannada|Malayalam|Sinhala|Burmese|Khmer|Lao)/i.test(L)) {
      return /[\u0900-\u0dff\u1000-\u109f\u1780-\u17ff\u0e80-\u0eff]/.test(t);
    }
    if (/^(Russian|Ukrainian|Bulgarian|Serbian|Kazakh|Macedonian|Belarusian|Mongolian)/i.test(L)) return /[\u0400-\u04ff]/.test(t);
    if (/^Greek/i.test(L)) return /[\u0370-\u03ff]/.test(t);
    if (/^Armenian/i.test(L)) return /[\u0530-\u058f]/.test(t);
    if (/^Georgian/i.test(L)) return /[\u10a0-\u10ff]/.test(t);
    /* 拉丁、北欧、东南亚拉丁等：别是整句 CJK/假名/谚文就算合格 */
    return !/^[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af][\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\s，。！？、]*$/.test(t);
  }

  function applyCopy(headers, rows, map, opts) {
    // 兼容：第三参误传成 collectCopy() 的整套 { map, seed, fallback } 时自动拆包，
    // 否则 Object.keys(map) 变成 ['map','seed','fallback']，一个语言都对不上、静默全走兜底。
    if (opts === undefined && map && typeof map === 'object' && map.map && typeof map.map === 'object'
      && ('fallback' in map || 'seed' in map)) {
      opts = map;
      map = map.map;
    }
    opts = opts || {};
    var seed = parseInt(opts.seed, 10) || 1;
    var useFallback = opts.fallback !== false;
    var slots = E.findLanguageColumns ? E.findLanguageColumns(headers) : [];
    var out = (rows || []).map(function (r) { return r.slice(); });
    var res = { rows: out, changed: 0, slotsWritten: 0, missing: [], warnings: [], langs: [] };

    if (slots.length < 2) {
      res.warnings.push({ level: 'warn', message: '这份文件没有多语言列，文案随机化不会生效。' });
      return res;
    }

    var skipSlots = Object.create(null);
    (opts.skipSlots || []).forEach(function (x) { skipSlots[x] = 1; });

    var pool = {};
    Object.keys(map || {}).forEach(function (k) {
      var v = map[k];
      if (v && (v.title || v.body)) pool[normLang(k)] = v;
    });
    var missingSeen = Object.create(null);
    var langSeen = Object.create(null);

    for (var i = 0; i < out.length; i++) {
      var row = out[i];
      var touched = 0;
      /* 内置库兜底时按行换种子：同一种语言在不同广告行拿到不同句子，避免整批文案一模一样 */
      var rowSeed = (seed + i * 131) >>> 0;
      var rowOff = Object.create(null);
      for (var s = 0; s < slots.length; s++) {
        /* 固定语言那一版整版搬过来的，文案不覆盖 */
        if (skipSlots[slots[s].slot]) continue;
        var lang = String(row[slots[s].index] == null ? '' : row[slots[s].index]).trim();
        if (!lang) continue;
        if (opts.skipLanguage && E.langCanonical(lang).toLowerCase() === E.langCanonical(opts.skipLanguage).toLowerCase()) continue;
        var key = normLang(lang);
        if (!langSeen[key]) { langSeen[key] = 1; res.langs.push(lang); }

        var entry = pool[key];
        if (!entry && useFallback) {
          if (!(key in rowOff)) rowOff[key] = offlineCopyFor(lang, rowSeed);
          var off = rowOff[key];
          if (off) entry = { title: off.title, body: off.body, desc: off.desc };
        }
        /* 有备选就按「行 + 语言」换一条：同一广告组里的广告不会拿到同一句 */
        if (entry && entry.alts && entry.alts.length > 1) {
          var altIdx = hashCode(seed + '\u0001' + i + '\u0001' + key) % entry.alts.length;
          entry = entry.alts[altIdx];
        }
        /* 文案源抓来的句子常常一句话就结束，正文短得像模板。
            短到不够看就直接换该语言的内置长文案（标题仍用抓来的）。
            只在 opts.topUpShort 时做：外部显式传进来的文案表（用户自己写的）
            仍以传入内容为准，不能被兜底悄悄改掉。 */
        if (opts.topUpShort && entry && String(entry.body || '').length < 90) {
          if (!(key in rowOff)) rowOff[key] = offlineCopyFor(lang, rowSeed);
          var offL = rowOff[key];
          if (offL && offL.body && offL.body.length > String(entry.body || '').length) {
            entry = { title: entry.title || offL.title, body: offL.body, desc: offL.desc };
          }
        }
        if (opts.topUpShort && entry && String(entry.desc || '').length < 20) {
          if (!(key in rowOff)) rowOff[key] = offlineCopyFor(lang, rowSeed);
          var offD = rowOff[key];
          if (offD && offD.desc) entry = { title: entry.title, body: entry.body, desc: offD.desc };
        }
        /* 标题必须真的属于这个语言。随机文案模式下统一取该语言的内置标题池
           （9 条轮换）；非随机模式也做一次文字系统检查，避免抓来的外语短句
           落到中文/日文/阿拉伯语版位上，FB 会把整版判成「未翻译」。 */
        if (entry) {
          var needPoolTitle = opts.titleFromPool || !titleFitsLang(lang, entry.title);
          if (needPoolTitle) {
            if (!(key in rowOff)) rowOff[key] = offlineCopyFor(lang, rowSeed);
            var offT = rowOff[key];
            if (offT && offT.title) entry = { title: offT.title, body: entry.body, desc: entry.desc };
          }
        }
        if (!entry) {
          if (!missingSeen[key]) { missingSeen[key] = 1; res.missing.push(lang); }
          continue;
        }

        var cols = E.slotCopyColumns(slots[s].slot);
        var ti = headers.indexOf(cols[0]);
        var bi = headers.indexOf(cols[1]);
        var di = headers.indexOf(slots[s].slot === 0
          ? 'Link Description'
          : 'Additional Link Description ' + slots[s].slot);
        if (ti >= 0 && entry.title) row[ti] = entry.title;
        if (bi >= 0 && entry.body) row[bi] = entry.body;
        if (di >= 0 && entry.desc) { row[di] = entry.desc; res.descWritten = (res.descWritten || 0) + 1; }
        touched++;
      }
      if (touched) { res.changed++; res.slotsWritten += touched; }
    }

    if (res.missing.length) {
      res.warnings.push({
        level: 'warn',
        message: '有 ' + res.missing.length + ' 种语言没有可用文案（' + res.missing.slice(0, 6).join('、') +
          (res.missing.length > 6 ? ' 等' : '') + '），这些语言位保持原文案。换一个覆盖该语言的文案源，或改用内置库。'
      });
    }
    return res;
  }

  /* 当前数据里实际用到的语言（给 UI 提示「要生成哪些」） */
  function languagesInRows(headers, rows) {
    var slots = E.findLanguageColumns ? E.findLanguageColumns(headers) : [];
    var seen = Object.create(null);
    var out = [];
    (rows || []).forEach(function (row) {
      slots.forEach(function (s) {
        var v = String(row[s.index] == null ? '' : row[s.index]).trim();
        if (!v) return;
        var k = normLang(v);
        if (seen[k]) return;
        seen[k] = 1;
        out.push(v);
      });
    });
    return out;
  }

  E.GENERIC_COPY = GENERIC_COPY;
  E.copyLangs = copyLangs;
  E.offlineCopyFor = offlineCopyFor;
  E.buildOfflineCopy = buildOfflineCopy;
  E.COPY_SOURCE_DEFAULT = COPY_SOURCE_DEFAULT;
  E.COPY_SOURCE_LEGACY = COPY_SOURCE_LEGACY;
  E.isLegacyCopySource = isLegacyCopySource;
  E.extractCopyCandidates = extractCopyCandidates;
  E.cleanCandidates = cleanCandidates;
  E.buildCopyFromPool = buildCopyFromPool;
  E.textScript = textScript;
  E.scriptOfLang = scriptOfLang;
  E.applyCopy = applyCopy;
  E.languagesInRows = languagesInRows;
})(typeof globalThis !== 'undefined' ? globalThis
  : (typeof self !== 'undefined' ? self : this));
