// Invented listings. Draw the words at the calibrated offsets so the tests
// exercise Windows OCR without game art, screenshots or saved player data.
export async function syntheticListings(sharp,{fees=true}={}){
  const words=[];
  const place=(x,y,label)=>words.push('<text x="'+x+'" y="'+(y+7)+'">'+label+'</text>');
  const names=["Альфа","Бета","Гамма"];
  const mods=["+10% к сопротивлению холоду","+10 к силе","+10 к интеллекту"];
  for(let i=0;i<3;i++){
    const offset=i*400;
    const line=(y,text)=>place(90,y+offset,text);
    line(40,"Образец "+names[i]);
    line(63,"Жемчужное кольцо");
    line(103,"Уровень предмета: 70");
    line(126,"Требуется: Уровень: "+(30+10*i));
    line(166,(5+i)+"% повышение скорости сотворения чар");
    line(208,(20+5*i)+"% увеличение урона от молнии");
    line(250,(11+i)+"% повышение скорости сотворения чар");
    line(292,mods[i]);
    line(352,"B / O "+(2+2*i)+" EXALTED");
    place(918,117+offset,(2+2*i)+"x EXALTED");
    if(fees)place(1020,163+offset,String(1100*(i+1)));
    place(880,203+offset,"Fixture#000"+(i+1));
  }
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="1160" height="1290">'+
    '<rect width="1160" height="1290" fill="#102457"/>'+
    '<g fill="white" font-size="21" font-family="Arial">'+words.join("")+'</g></svg>';
  return sharp(Buffer.from(svg)).removeAlpha().png().toBuffer();
}

// Enough for both of the first two offers, with neutral starting slots.
export function syntheticBuild(){
  return {level:60,dps:1000,ex:6,gold:10000,upgrades:true,lightShare:0.8,lightFactor:300,
    castFactor:150,critChance:20,critBonus:100,str:50,dex:50,int:100,minStr:20,minDex:20,minInt:50,
    fireRes:75,coldRes:75,lightRes:75,slots:{left:{},right:{},amulet:{}}};
}
