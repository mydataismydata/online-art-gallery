/* The oak leaves and acorns on the frame of Rubens's Death of Adonis (arch.js
   OAK_LEAVES): how far they stand off the reeds they are laid on, read from
   the photograph of the frame, where the backs of the leaves are bright and
   the gaps between them dark.

   One string to a rail, a point every `step` cm: row after row from the
   moulding's outer edge in, each row running the way the moulding does. A
   point is one of 64 characters, from `low` (sunk out of sight in the reeds)
   to `high`; a full stop and the two characters after it pass over that many
   points with no carving. */

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
const step = 0.5, rows = 21, low = -0.5, high = 1.6;

const rail = (text) => {
  const h = [], digit = (k) => DIGITS.indexOf(text[k]);
  for (let k = 0; k < text.length; k++) {
    if (text[k] !== ".") { h.push(low + (high - low) * digit(k) / 63); continue; }
    for (let q = digit(k + 1) * 64 + digit(k + 2); q > 0; q--) h.push(low);
    k += 2;
  }
  return { step, rows, low, cols: h.length / rows, h };
};

export const LEAVES = {
  b: rail(
    "00000000000000000000.1F0000000000000000000000000000.1G000000000000000000000000000.1F00000000000000000000000000" +
    "000000000000000000000000000000000000000000000.1I00000000000000.0200000000000.1J000000000.01000000000000.1I0000" +
    "000000000000000VSQPQSSSQORUUUSPMKI70.1D07HJKKKNRTPNMLMOROOSRSUVUTRL70.1E0GJLKIJKNSTPOOMMMNPQRQPRSNA0.1F5AHMUVV" +
    "UUWWXVPNNRRRL7AMTUTTSRSTUUSSSQRTUUVVSRQRQRTTUVUSPPRUWWVSMLNQUPA0.1I0ANLHHKQTQLKJA007AKNLLLLLJA2.1I05JKLNKG0.01" +
    "5HKLH05MQPK5.1H07IJIPTUSQQPOKHHJLNRgdaYXcccaWdhhgdaXVQKA0.1C5IKMNQQTZbYZYWVXYYYcaagihfcQH000.1C0GLOOPRTVacYYYV" +
    "TWXXWVVUZZO7.010550.1A0AJOUdhiggjkkidZXZZYQAIRchfcZadfggfedZcfhijjfcbeefgghigaWagkkkjdWVWbcSA0.1G005IRTQOPTZWT" +
    "TQJ52JNQTSRSSSOJ70.1D0000.0105ALQL5007NSSL7ANVWN70.1E007JOQRZffdaWVXTPPRUXcligdbegfcYejkjiklkdSK0.1C0555KPTVYa" +
    "dkliggdgggebhmmljYM7A520.1B277AMTYacdcjkigiheaXXUXZP707JJA0.1A27IOUcgkklnooonmljgZSRYinnkdchkklnnjcglnoonjdgln" +
    "nmlmnmgflopponkihgcVM70.1F0AHLRafbXUVZadeZOAIPUXYWTQNMLI50.1B05AGHA00AHNTPLJLPYgfVQPRWXQJ0.1D07AIQZdehkjjidced" +
    "babegimkihhfgfcYbejjknpojWM0.1F0AHKMSYhopomliknmkimoonngWPMLJ200.1C0HMOSYfinpoooomjddabeWNMNRNH00.1A027IOWhklk" +
    "lnppppolkihilopokhlnnmoolbfmoopolfioponmmnkgkopppnlkkkfTLA0.1G0HOWdjkeaWZdhlmjaVWcebXSNKA2220.1B2AJLPRMA7MSZfd" +
    "YXYbinnigcYUPKG0.1C05JMTckmklmighiggggfedaamkikmkhhgedflmmopoiYOA7520.1C002APZlopoonmnoponmnoopnibXVNIA70.1B02" +
    "57NZjnppppppponnlkmhZXYaSKAA7500.1802LUhlmlkknoppnilmmmmopojiknonopmcemooonjjnppomjjjhhnpponliegidRI0.1G07KWhm" +
    "mlhhgjmoppolkkmmgaRK52.1C057AKOSaeWRRXglnnmlllllmmmibTL50.1B000AMTfmponnmhgjkjjjkieYQNkkmopolhfefinooppngaWROL" +
    "J70.1D0HRdmonmmmmnoopnjjmnopokigZVSMA0.1C07LXhnoooonnopppommnkjigYSQPNKH70.182KSafggjllmoppmledhkmomeaainnopoi" +
    "hmoonibgnppolfbejnponlkicWXaZSLA0.1B2225AKRfnpoommnoppppoooppnjaPJ0.1C0AKMOSXZekiggimnoommlkgefikjbQJ5.1B07HKL" +
    "RZkpppopponmllnonkgXNAjjmnnppmiggfkooookdceecXQK20.1C0HQclonmmnnnnmmmjfiklnnigklkhXL500.1A05HQdmonoonnnnooomhk" +
    "mmkhcafgcXQJ200.160HNRTTUcijiknppmcZekmmlfaYflnoppmlnnoniafmooomjehmpomifdXQMMNNNK70.1A0GKMNOSakoppnlloppoonnl" +
    "mopokYM70.1B02KTdgijgglnnlkjklkiillhegiliXM70.1B2JPWYaciopppppppommookhdWPLihgfenpomigcgmnmlgfgfghgWQMA0.1B05M" +
    "TemnooponomkjjillhkkdfmppneRLH70.1A02MXgmnoponnnonnkeikmlhcclonkZOKHA0.15057AAAKQWacdinpngdfmonkeZYdjopppomnno" +
    "njdcfknonmkkmoomheaSK5225550.1B2KVbdegijnpnigjopppnnomlmnmeUL0.1B2AKQdmoomfdkmlljefikjhlonkkjgaPA0.1A05ANbkljg" +
    "knoopppnomkmomgdZUOAihdbdknonkgcekkigcjmkkijfaUL2.1C07MXgjnponlnnkigglkeghciopppmdWNH0.1B2HNWgloponmnnmkiglmkk" +
    "gadnppohXUPK5.170000AJNSVWdjlmkhfkkkkhcegjkkkkkkkkkkkjdchkkkkkikmonkdZRH0.1E0025NclnnkigmnniginoonkmnmmmkfTLG0" +
    ".1A0AKRakppojdbhhhkiabfjlkmoonnkdRI2.1A07JNUiopnlnlkmopnjjgehiggfbVNAfdcegfhmmifbafhgfchnoomnnldQA0.1C0APbgknn" +
    "mlljhebchgbeggloppppniWL70.1A027NWdloonkkjhfedkkfffdiopponljcPA50.1905HJMNVYbghbYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY" +
    "YZcklibZRA0.1D05ALNTgnppngdkjlkhehklllmmnmkhaN500.1A0HRelopppnkedbdhfbbeijjknmjhdXM50.1A0AQbhnpppolffjnnlhdabf" +
    "iimmiZNAXYflnkinokhgaZdijfdknpoopoiVH0.1D2HOUckjihfdffdbccaehhjlnppppndUNA0.1B0ALRbijhedeijhcggcefglopppooniWP" +
    "H0.1A0027HOWdhcTSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSWgheaZSL2.1D0AOWbfmoppplgiefgdbcedeihghcWSOH2.1B07LWlpppppokeb" +
    "bcddijjkheefbVSQOH2.1A02ITioppppmeaehjkkhffhkmnookYMAMQclmnnopnkjfYZgiefmnpppppkUI0.1D027IQYYYadeijgcdfcelmjgh" +
    "mopoolfVL200.1A05LPTVXbegkmjeeecimmjjopppooniYL0200.1A0HNYgbWUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUUYdecaUM5.1D2ISf" +
    "lmoppoomihcbcbgiifZaaXVPIHA20.182522KUfnppppojgfgfehillkkhcYUQLAAA50.1A0HOXjopoomicbikjifegjklmmmlhWL27MXhklmn" +
    "oomieYWcfcinnppopokWL0000.1C05KMNOVcfgigejnlknnlgglnnonljaOIHA0.1A07HLORWaeijgilmjloolhnppppnmlaMAKG2.1A0JQYUO" +
    "OOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOPWedVL2.1B00APZgknonmkhjmldcfeffheadbTMJ200.190AKH7MYjnopoomhgjjkmoonhdbZU" +
    "QNK7000.1B2AMVdloopnigddjkgeddhmmnoonlfVMA5MXimoonnnmhebWVYbgkmopoomiWNIHHA5.1C05557MTZbjjinpomllkjjkhgmnlicUU" +
    "SK7.1B0057IMUfllhkoonllmlkmmmopokhaQQPJ2.1A0KTSLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLNVdUL2.1A07AKTbegjidaXWc" +
    "hjgiljdXXVTXWOA50.1B0HPOMPahmomjkljihgknookaUQPNI520.1C027LRaglnopnjihhkieikklnooonmjfZPAANYhnonmkkjihfZVWbfhi" +
    "lmmljgaUTWVOA0.1F07LOSdihlmllkihgffddijigdZdTI5.1E00ITfjiehklljhgfeedbgmnkeaYaSH0.1A0LTOLLLLLLLLLLLLLLLLLLLLLL" +
    "LLLLLLLLLLLLLLLLLLRVOH0.1A5MPQVacZVSOMLMPUadffcXPMLLONH50.1C5LWYTUcgihbXaddcdfihfeZPLAHJA0.1D0ALOSWcgjklkjjmnm" +
    "mifikkkmmoppnjebQARVdgmpomigghheaYXWacdfhhgffeceifSH2.1G0A7LUYYZachihggfdcbddbbcbcRA0.1F0GNUYYWZbaaaabbYUTUYcg" +
    "gcZbcRH0.1A0KRPPN75APPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPPRMJ70.1A2MUVYZWPIA72257MUZXSOMJ505JJ50.1D5MXaWXaXUUPNOR" +
    "STWYXTPNLH505A5.1E2KRXZZdfgfcZZdimljidcacghhmpppmfaQKcehhloolggigddedbVVWVUWXXWWaZYZXRK2.1H00HLPPNNPVXYZZYXVWW" +
    "UTTVVUOA0.1F07HKMMNRRONOQTURMLMPSVXXWZZRJ0.1A0JNMLI507JLLLNSUUUQNMMQUUUTOPUUUUUQONMMNNNNLIA70.1B2KOTYWQK700.02" +
    "02JNQOKHA70.015G70.1E7LSSRTTOLKHAGJKLNNMKA7750.01000.1E0HMSVVXYXVTPPRWcddggfbehebhmoonhYN5jkkgjkkhfhikjhjhdWSR" +
    "NKKLLLLNNMMLIA0.1J07IHA7HKLMNNMMLLLKKKLLKJ70.1G00575AKK757JKKJG57HKNMNPSTMH0.1A0GIAA70.0105552ILNNLH757JNOOK7A" +
    "KMNNLH757777GA5200.1C05HNSNKA0.0505HJJ700.03000.1F5IJJJJJH50000225G7520.1M007KLMMMLLKHAAMRUXelmjkjfcefijlhZN2g" +
    "hgddcdbeijjjhgeYUQOKG220057555200.1L000000027777555552255220.1M0220.010255520027A7AJMLH50.1B02000.0605AAGG50.0" +
    "10AIIGA007777750.04000.1H05KMH72.0700220.1N002002000.06000.1R05555557200AKOQUcjkihhihgccdgeWMA0000000000000000" +
    "0000000.3S000000000.1P00000.0300000.1Y00000.3R00000000000000000000000"),
  t: rail(
    "0000000000000000.1O0000.05000.01000000.1P0000.05000000000.1Y0000.090000000000000000000.0400000.010000.1T000000" +
    "0000.060000.1S000000.08000.1N0000000000000000TRQQLAHNRQOPTTM720.1E00000005AHGA775027AA55AGAA70.1M05AIAA0.0307I" +
    "MKHAAGA0.1J0005777550.02057AAA5000057557AAAGGHIJJHAAGHHJH505777AIH757GA700057750.1I0000AMOKAAAJA7505557GGA0.1M" +
    "000.010AGGGG502572005AG70.1L07GKNLLKLJAAAAIJKgdaYQOQXbWWYfeUMJA2.1D0FAAGA5GJOQPOMJHHLOMJJNOPPLA00.1J0AILPOK502" +
    "05HNSQNOPOJ2.1I057ALOPONLA525ILMNMIAAAAIKKKLORRPOPNPQPRRRRQPNKILMNNMPNMLMPQMIHILOLH2.1H05AHAIRXRMOPSOLH0HLLLJI" +
    "A0.1L05A757MPPQOIAILKA7AHMMG0.1L2GLRUTTSWUQNKIG5GlihfZZehhZbejjcWQLG50.1B0AFGJJH2HQadcYTTTWaYSRXcecVNH5.1J0GMR" +
    "WVO75IAAOVbZVYbWM50250.1E5JLNTadcaWPNMMPWXYXTTTTTTUSRVcggeccYbffgfggcYWVVWYZYXXWXYbfeYVVWYZQJ2.1G2ALRUSSZdXWZb" +
    "daUMANVTM50000.1J0AMQPOPWaadZTSVXURQQRVQH0.1G0550.010GOaccbZhhcQH5000khjkigikhbfhkkjfbWMG0.1C0005AH5APclnljkkk" +
    "jgdXaikjfXNA0.1I07MSYYTNNROPWcfeYafaQLA7I50.1D2AHKPZjmmjebYYaiihhijjiiihcbgmnnmkhdfkmmlkhcchjkiggeehjmmnnmkjjk" +
    "iaN50.1C0000ALUegddfdcfgikkfYVYfaPIGGI5.1I2GNYedcdecchghikliggeaXQJ5.1G5IG000ARdegdckmgSA20.02WYgkmljkkjkfikkj" +
    "igUJ0.1G5AILTfnpoopppoljegllkjdRH2000.1G2KSdigbbeddhkjgachhaTNMMJ520.01000.18007JTfmonnmlllmjgknnoonnlegloooon" +
    "iadknmlmjhhlnmkihefknppponmkkjaQH5.1C07AAHLRellghjkkmnnnnmkjkmjaRLIA2.1F005ALVhmkjkljilnoooommnmiWLA2.1D000AKL" +
    "MNMOWfdfijmmhXPLA0.01JPahmonmmnlfhlkklkXK20.1G2JQYhnpopppppoolkklkkgVMHGG7520.1D0JSenonmmlmnnmkeaejieaYSMLJ72A" +
    "A50.190APajkilnnnnolijjjnoookcdilooonkcglnllmmnmoonmjhedkoppoonjgghXL20.1A020JMPRVaknkiihlnoommmmmmmkkgXMG0.1D" +
    "057AJLNTclmklnonnoopnmlklmmjWK0.1C057AHLRWaaaaglljmnmmlhaUI50INWelooonnollmllnmZNJ7.1G5JQainpoonoopppnjjmlmjYR" +
    "QQOLJG2.1D0AOZlononnooonmhbchlkjgYUVQAAKKA0.192IPUZbchlkjmoomjghnoonkeaYdlnonlhkmmlkkjmnoonmfcfinppoonleZZcTK0" +
    ".1A2AIINVaceflljihflnnnnmmmnmlkibRJ50.1D2IMPUXagklkjkmmnooooonmmmmlfTI0.1C2INQRTYgmnmkmoooonmnmicXOI2TTWejlmml" +
    "mnmnonnnlcTN70252.1C0AOblnoooonnoooniilmnleZbfdZTK500.1C2LUfkkmopomoomjeefmmlhacfaSQQL70.190GJLMPSVZbdjnonjhko" +
    "pomhdYXemnoomlnnnmkdbhlnmmmhdknppnlkieaXWWRK0.190GLPTXdgihejjghfdkmnnmknoomjidSI50.1C002KVfjlnonmjgghilnooonoo" +
    "nnlhXNA0.1A05ALWdgffinonmoomnlikmlicXQK2dZZefcfjiijjmooomjfbRIAIJA0.1C2LWfikmonljmonmgehlnmfbgmnjbOJA50.1B2HNZ" +
    "gilopmjmnlhccflmjfcjnjgebPA70.1802525HKMQTYfjlljfinooleedejnoopoomnoomeafikmlligmoonifeZTPONNLA0.1805KTbgjkknl" +
    "gihegeaglnnmkmoomgaUMA0.1C07AHNaloppokkieffdgknnljmnnkfcSI0.1A0AINTekllmmmnnnonjicbdgfgeXOJ2hegiieglkhhhjnnmif" +
    "hjdWUUQI70.1B0AMTXeknmlikmmkfehilleckopokZRLH0.1B05KUafloponmjgdaejljgehnpoonjZRK70.1B0007JLPTXdigdfjjlmhhijjk" +
    "loppnkopolffghfihfbejkljcbdVM777750.1500000HPbknonopomhcbfcXaglmnmmonkaRMA0.1C27JOTZjoooolghfdffaaglljikljdWSM" +
    "70.1A0JSbgmnnooolnnnlkheabcegihXMA0hgloonnpomjgegggefhmnkkiaQLG0.1B07LOWgkllklkifbcfgjkfhnppppmfVK5.1C2HMOUemm" +
    "mlieffecfhghhjnooppojcPI70.1D027HMWeifahmmnnihijiffnppooppmfeghkhghheadfgeaaaSK2.195AAA77LXkoppppopnidabZbfijh" +
    "jigihaPI50.1C07JPajmopppnlifaaccZZciiijjgcUMI70.1B5MZlopooppnjkkjfgiihgimoomaM00dejoppppppmfbaadgigloppolgXL2." +
    "1C02ANUXbdfhfeecadgiihmopppppndO50.1B0257LUcehljggiiegjhmnlhhloppnjYQH0.1F0AMXghdcloponmmmlmjimnnmnonicachlmmn" +
    "nhZcefcbXSLA0.197LPPPQVfnppppolnnicXZadikkidVQRTOH50.1D2IOZkoppppnhhhdaZaceffhedcaUPL700.1A05HQenpppppnjknmjea" +
    "ahmnoppoiXMGHTWelopppppmeZYXafjlopppppncM2.1D02AILQWbfeeggbdghkmmlmppppogRI770.1C0HOVZehhedfkmoomoolddkoppomfV" +
    "I520.1D07LVdgjlnooonnnnmmlkljihjjhecbejmnnonhcdikheUMH5.1907NWYaeimpppopmhmolfbfhffggfYOAHJA0.1F0APfoppoonkdgk" +
    "gabhjiihgeaVSMA50.1C2HNYkppppppmhlonhbXXgnpppplZN7GLJPZgknopoolgedXXchkopoooomcN7200.1C00ALPWcdffcdlnmnomhgmop" +
    "pplbTNK520.1A0AJMOQVbdfijnoonmljeeimnoomhZPLJ720.1B07NaghkjihjifegkmmlijifefdfiijhjkkkkllklnolgRA20.190AMWbeln" +
    "nnnkhljhjkkiikmjfbZVQK5570.1D0002HQgnonifeddhjhcejmlkjfZRMKH2.1E5KUenooopoonjlnlccbaflnooniUI05AKOTYgjklljfggc" +
    "XZgjjljgdddddUMJHA2.1D27HMRZijdfmoomljfdhkmppoleTMKJA2.1A02GAHMSWbebfhjmljfcZZcdfkkidWTRNJ5.1B0GMUTUYUTUYYRRVe" +
    "igecbabcbWWYdkmmmlkkkjkkkibWMA0.1B7MYfgigcaYVVaZZadhecccaVPNLJA0.1F07JKKMTcffcSPRWabbaURUcghhcWOA220.1B027AMWg" +
    "lnmmnnmljkjiabdccgjmoldSJ200JKLQacfigdbdaWVXfgfeYSOOOSYZUPMJ5.1E00HMWffYYehigebaXYZbjmmlgXRTQK70.1A0002HLOQTQP" +
    "RWcZXVTQPPSRVWbdZZaWP7.1B2IJLAILIAKNOIAOYaWSQPQXdZQNOUflkidaZZYZZXVOKA2.1B0ALVbaVSOLKKLNNOPRWTONMMKA2272.1G0GN" +
    "RSTTROONJ7KORQQSNHIOQSUSQLA0.1C05HKOSafhhghjlkjhedfYXWXZabgkgVMI5.02527NWYbeffgifabbebYXSM755LUbaTNJ2.1F07INST" +
    "ONQSTTSRRQSSSWYZaZVSUSLA0.1D057AJLJAAMPNLLKJHHKJKLSVRQQPNA0.1A7GAH5552057A5ALTSNKAAJSXSK7HLUaaXRNMMLMMMLA200.1" +
    "B07JOUUNIA5227AAAAHNL755552.020.1H0GMSURNJ77A70AHKJIMK75GHJLIHHA0.1C0HLQXadbZYWXcgfdZXaecbZZbaZbdaOA50.0205ANW" +
    "XZbhijmnmlfaVSQMJ700HMRSNJ70.1G05GJJHAAHHAAHHIKKKKKLNPNLLLJA0.1F005A700775022005A50HLLHA7AJA0.1A57020.0500AIKK" +
    "JH500GKMKH00HKMMLJ557757AA2.1F07HMOK200.02000005GG2.1P05JLMJA20.0100.0100555GG5000572000.1D0JMMPSURNMLNRVUTSSX" +
    "cijheecefdZOA55507GJMTVXaijkkkkkhZTPMI72005AHHGA0.1J0250000000002575257GIA77550.1J00.0B0.0107AA500000.1N277552" +
    "0.0105AA75005775550.04000.1H05AIG0.090000.1Q057A75.0A0000.1M0577AAHAA75AHLOPPQTZhjjijijifZRMKKJ700000000000000" +
    "00000000.03000000.1c0000.1e0000.1b0000.1a000.1g000.1f00000.020000000000000000000000000"),
  r: rail(
    "000000000000000.1O00.050000000000.1J0000000.030000000000000000000000000000000000.0100.010000000.02000.02000.1I" +
    "00000000000.04000.1R00000000000000POMLLLLLLKLLKH720.1F0000.01005A777777AHJJKLLH75200.1C005AGGAAA7555AHKKKKHAAH" +
    "KLMLLLKJHHHLMMLKKKKKKMK50777AHJIHHA55AA7555AA20.1D0577AHJJJJJJHA72257AA20.020220.1G0005HKNPPMG202KOQNRUUUTUTRR" +
    "VVTOLH70.1E5AA7557HMOPPQQQPQRRRUVOMLHA50.1A05AHMOOOOPNNNNORVTTVRPOQUWXYYXTQRTUYZXVTTUUSQSPIHLNOOPPPQROMMNPNNNN" +
    "OLHA0.1C5JMNNPSQQRRQPONMMMMNKA5227IG0.1E027GHIPUWWUOA225LTXAPZdeegeZbijfaVPK50.1D5IKLMNNQZeffffffeecafgYVVSQLA" +
    "2.190GLNRXbcddccdddfigfjhdbfjlmnmlgbfjkmmlkhikkicaZTSWcdeecfgdYZbceccbZXSNJ5.1C7NWXYdfcceeegfbaaacbUNLMLLLI0.1" +
    "E0GKNSWdigdbUONNMPVYAOZehklhdfmolkgZRI5.1D05ALPRTajooonnnmljhhmnhehfdRH2.1907AALTelnonnonnmnmjllkjlopppnmjgino" +
    "ononlnooljiiefknnnljmljilnnonnkZTPL70.1B0ARegglnmikmnoonmnnnniXSQLHA50.1E0HQYglnnhfigccZVUSPANYfilnkhhmomnljcQ" +
    "7.1F07AIMWioppponnlkjimomjmnjTA0220.170007MXimoopppnmnnmhdefjmppojjkjinomijjmoplejljimppomjjnmnopppoongSKHA0.1" +
    "805755LWjkkopnjnpppoooppppnaPK700.1G5JTelopneclonkgeYOANRZghkoomhinmonohTA5500.1C002HPblppppponkjhjnonookVL7HH" +
    "200.185LVehhiloommnmmhddehlopohdfihmolheeloojdikkmppnighloopponlgggbQA00.16000AMRQQRZkmmonkjopopppppooolVK70.1" +
    "D05777AMXhnppngfmpokjjdRMVYbfiknoojinmooojXNNLH50.1D05KSdlpppoppoljijmnookbTQTRMIA0.172KQVWWWYekkjkmkhgfgilnoo" +
    "jfikhjnmjfelonjfhiloppmhhjmooomidZYZaXPI7.160AHINXfggfcimonjfjoppopppokjkeQI0.1E2HOQONSckopppljnonlkmiYWdbYcgk" +
    "mmmhfklnookbXbZQI2.1E0ANajnoomoppomifhjnmhgdcedYQI00.1607HHHHILSchfdhigeghilnlkhfkmjimmlggmomfcfglopnifhkmmiga" +
    "UPNNNNNLH5.160HQTYgnoolchmnlhdjmoolnopnfecVNH0.1D0ANaggbZdkoppojhlnnjghgedgdZejlmmkfbhkmomiabkjaOA20.1C07MYhlm" +
    "lkklmmlhcfglkfhigjliWMA2.170220007LTYYYacedfgdfjhigegkljlmkfhlmibcfcgmnibaeggfcaTOH5255AG50.160IUbfkooojagllie" +
    "ZdgjmmnoomcYUOJA0.1C27LUiongcbinppmhimonjbZZddedejjknonhafjmnmhefmmiWNH0.1D2JQZhlmkfdggebYdcggeiljimmfWNH2.1C0" +
    "7LMOVZYbddgfghdhhdadijklhehjibYabZelnjbaaaYWUSNJ70.03000.175NYeimopnfYgkiebWZdfhiimnhUMKIA0.1C0GLRbmpoheZdkmmj" +
    "hjnomkfcYZbfgikhhnpokdfhilkghjmmmfWL5.1D07HNUbgieadhcXWbYbffhnmjlnniYN5.1D077LTZXYdglmlhcdcYXafijlifgihbaaZbjo" +
    "okbZZcbVPLJ50.1D05OagknopnfaffecXUZdcbceihZM7550.1D0LVekppolhbffdfghjmlfghfcabkkkljiopokiiedkldeklloldPA0.1D00" +
    "AIPYfeZZfbWXbbfkkhmommnonfQA2.1E2LUcedfjnpolihbYabehikhfgihijjikopojfgeefXNA20.1E0HRdhknooldbeejibXWYYXabaZVL5" +
    ".1F07NblopppmeafeZbejmnlhjlkjgelmmmnnpppnmkfdkkcbjmlooiUH0.1F07KTaXQQXZbillkmnmooonooojXMA000.1B5MYkmmmnpppoom" +
    "hdffeegfdehhfloooopppmnomkiZM70.1F2MZklmoonfaglmoomhXWXVSPOPOJ5.1F0IThoppppmaWccXagnoomllllmifhklmnoppppnkifii" +
    "cfnonookWI2.1G0AMPMKNWbcgilmmmnnnnooppngVNLI75.1907NcnonnoppppponllkgdcaagkjhnppppppppppponcNA0.1E05Odnnnonjcb" +
    "hnpppplbehaOA57750.1D02AMXlppppplbUWWWagnpnmlllkjdaZdhjmoppppnkjgffeglnonnjZOA5550.1D2AGG5HNQQSTdmnmlkjhkmoool" +
    "eWVSM7.195KRemlkmoppppppoonmidaZcfiiilopppppppppppndPJ70.1A057AKSgnnljgcaekopppplehibNA0.1G0AJOWgopppplfaXZXad" +
    "gmonmlkigdUPPUekoppppnjhkkjjjgdeikifaVQNNL70.1D000007AA7JXknonmjffghjlmidcaO70.187KQYcXWZfkllmmkiihfbZZegdcfgi" +
    "knoooppnoooolaRMA0.1A0HNNQYhhdYVVWcjnooopnhcZWSLG0.1F07KPVelmmmljbYdghdfgfimoonkgbVMAJObkopppolgeijkmkdXXabaYW" +
    "ZXTSOG0.1I0005HTehhfcaXXYYXYfhbYXNH2.182AJOQLKLQVZbdcYUSRQPRYfgbWUSSWchjjjiedeghcTLI70.1A5KQSVaaSONNNPUbggghjh" +
    "aUOKJGA0.1F5JOUZfeaZYWWUVahjgjifgkmnnkfZTL5AMYjoppoomgacdhnmeURPONNNQRPOK50.1K5HJOQOONLLKLLLLNUXSQQNI5.1905JKA" +
    "27IMOOPOLHAAAHKQVWROMJHJOTVURRPPPQRPMI50.1B7JLOPTRKAGGAHJMONNORRPNI2000.1G2GKNOROLKJKNPSYgjklghihgijfbZTL5IMUd" +
    "ijjghjhaYadjjdTNKIGGGJJJJG2.1L7HIKJGAA5225777GKMLKLJA0.1A2GHA00GIIHA7500000AJLMKJIA07IKKKJJJJJJJJIG2.1C27AJKLK" +
    "G0000027777GIJJIG2.1J05GHHHG700GIMPVdhkkhiidYXZYYYTL70000000000000000000000000000000.1L00000000.06000000000.1B" +
    "0000.010000000.0600000000.01000000000000000.1E0000000.0900000000.1K0000000.020000000000000000000000"),
  l: rail(
    ".0600000.1U0000.040000000000.1G0000.030000000000000000000000.0200000.0200000000.0200000000000000000000.1F00000" +
    "0000.07000.1P00.010000000.010000.0505GGG720.1N277757AA700277AHJLLLNA0.1E027IA000.017JMNONLLI7AKHHJ55HJJG055ALM" +
    "LA205HJMLLK705AGHHHJJHHIMNONMLLIA50.1D05HJHGGAGG55775505AA50.1M07705KNIAA505HKN220007ANOMLLA2000.1I0AIJJJKMOMI" +
    "7HMPQQRTRSTL72000.1A0GJLH25757HQYaaXWOHIQRQPIIPROI5HNQWYVOI5ALQSSVRA2HNPRRQRTTUUXabYWWUROJ70.1B0ALPRPOMMPOMMOO" +
    "NLAIMMKA0.1L5JK7AOUSSQLAINQOJKK72LRVWWXWQMIIA0.1H0577AINXdZUSTafghhhcZcVQNMKA0.192IKOMMNPNIAThlnljZRTchgbVWcfZ" +
    "RPSbejkdYSQPUaabhZPORYdecdhjkkklkllkhZQLH50.1905ANWbbZXUYecaacdcYUUXWQJ2.1L05MRSWadhdXSQRNALORLJQbbbehjdYUQLA0" +
    ".1K0GOdmljijmooonnifliebYP70.19057MQSVaZTSbloppniZbjnomkkmlhddflnonhggfdiligmjecchkfdkopoooonnonhXM750.1A0HPYi" +
    "mjeecgnnnmmnnkjjjeQA0.1H252205PcheegnnkeTNLJ7MWVVajijgionlhbTJ0.1K0GNbmpooooppnnnmkoonmhTA200.192HLPVdigejoppp" +
    "olfbehnppomhdeknppppnnonknmihoonlhghhkopppppmijjhbUL0.1B0AMXjopmiigjoppppopooomePA0.1G0ANOONNTgkglnppleRI575MZ" +
    "ijknnmffopomiYL2000.1H0AMXinopppppponlhmppokYOLI75500.1500AMUdhhfglnooonjfginppnkifdhopoooooonlnmlnppooljkmopp" +
    "ponleaccbYSL0.1702220HSfoppmkjimppppppppolhYMA0.1D0000LUbbaadkjioppmieULHA5MalnnnongemppolbOLMLA20.1F0AJQXdjoo" +
    "omnppnjcfmoomfbZURPMIA2.165JNRRQPPWehilnlhfglooniggeioonnmnnmljljjnoonnlkjlnnnlgfbRNONNNMH0.170HMMA7Shopomjhgn" +
    "pppppponlhdTK50.1C2AILNPYjllmmpnnopnjigaUQNLPajlnnnldchnpoleUUZXQA2.1G5GLSaekljeglmlhbdjllhfkmifeaUM5.1607AA77" +
    "7HNUYYbimjhdeikjeghfgknmkjlmljiifglmijkkkhijkgcaaVM75557750.1600LUWNJThloomheemonnnmmkhfcUMA0.1C0AOVYaZchjlnpp" +
    "omomighdcbXUUVZbcknnjbbgnonjbYbkiYMA50.1E07INWejlibacddcYadehdbjoonmjbPA00.15000000AMPSTZhkhfdfiieZcecacjlihjm" +
    "khfcaehidgggheehkgYUURK2.020000.1605AOYdVUdkjnokeddiifegjllhdVLG2.1C05LVgkmlihilnooljkihgfZZaYZbYaceimolcahmnl" +
    "gaacmnhVNLA0.1E0AJOWbhfZZYZdbWYaZbbblpponkdUMHA0.1907JKMPZghcZailieYZaaZZfkhhiligdZZcffcefhhcZdijaQNKA0.1B0ALR" +
    "YglhhlnkmlhbbYcdcZbehfYSMA0.1C0HMSdmnoojjikmmkhfghhhfcghefbWZdggkoojeihgfbYbenpngaVM5.1F05GKPXddecdgeXYZZZaakp" +
    "ppnlgcUMA0.1A05AIMWecabemomhdiieeefihjiigfcZZagjijklkfaafiZOJA2.1C05NZjnnlkmkhkkjcZWbggdeiiZOIA2.1D0LVelooookh" +
    "jjijkgccdfjgflmjjRQWcfelonjhiaXacXZenppnleP50.1F025JQWbbYZbbYccchhcgmppomkiZN5.1C005KUefhkmpppnmoomjjgghljfddc" +
    "cghloooopomkiiiYN70.1C25AOcmonllkeelnmgcXYdebdgdTK00.1D05NZlopopojejifefabehlnmkmlebALUehjnopnkgaWbdWZhnpppohS" +
    "I5.1H0GJNTVWbaXckmlnnibgnpponkdO7.1E5LVjnooppppppppponkhfihdabcflnppppppppooolYL7.1C0ANPWhnoonmhbfmppnkdaeeaWW" +
    "QKA0.1E2KSenppoomidffbYYZgknoonkkgVP5KRagkmnoolfebcbXbjnppppmbP7000.1F07JQTUVTRaknopolehnnopomgRA5520.1A5LUkpp" +
    "ppppppppppppmhbbdbZaeinoppppppooopoiSH2.1A055ISbgloppnkhgimpppngfjfbVSMA0.1C0025OalppppnlkfaZWWZeilnoonljeQAMN" +
    "TbhlmnmnnjkhcaYcilopppngVKHHA0.1F2GLMMLIKQYchmlkffighmooiWMMMG0.1A5IQelmmnnopooopoonnkcXaddbdgjlmnmllmkjlnnfP7" +
    "0.190AKNOVfiloomhfgggilmomgfcUQPNJ5.1C0AJKNSgoooooliidYVVcgiginpppoldPAXVYdknooonnlnoligebbhnoomfYQRRLA0.1E07H" +
    "G5007HLOXilmeYXWWcimkdVTQH0.1A0GLRVXXZdjkihjkifeddZWbgfbdffdcdZVVacbdggYM70.190AOWZbfghiheZWWXbYYZeedbVM5JJA0." +
    "1B07MSSXbklgfghcacaWXZfijfgmppppnfSNfZYbjnppoonlnonjeaXVahjieZYWXUOK70.1E2750.02025HOXbgYRONNOUaefZVPH0.1A0GKJ" +
    "JKKOUXXXYYXUTSRQQSXaZUTVXYXSNJKPUWYccTK50.1802APadacdWTSSPMMPTOLMSVXUNH0AA50.1B7KRXXdghbRQSWVWWVXcccefcchloopo" +
    "hWReXUWeknonnmjllkkgXSRSTRQPQTSOMLJA0.1M0AHKNRMHAAAHKPUXUQNI5.1A5HJG227JOPOOPPOMKJHHJNQRQNKJKMNKI5AKNOPSQMI2.1" +
    "90GIMRRQTVOJJJI75IMI5HMQPLA2000.1D5HORRUUSOHAJNQSSVbfghfdhjfeilnmcPLVPMNSafgfikifdffeWQPPOKIIJKKIA750.1O000IJH" +
    "00007HJKMLMJ72.1A2GHF007HJJJJJJJIA502GJKLKIG27AAA50AIJJKLKIA0.1907AHKLKLLJ722200GIG2GKMLI70.1G05JLLLLJIA2HKNPQ" +
    "UaegiigjidadhgeVLA000000000000000000000000000000.1T00000.03000000000.1C0000.0100000000000.0200000000.010000.02" +
    "000000000.1B0000000000.0400000000000.1I000000000000000000000000000000000"),
};
