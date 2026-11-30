export function scoreChange(count, action) {
  const { type, receiver, payer, amount } = action;
  const valid = seat => Number.isInteger(seat) && seat >= 0 && seat < count;
  if (count < 2 || !valid(receiver)) throw new Error('เพิ่มผู้เล่นอย่างน้อย 2 คนและเลือกคนรับแต้ม');
  if (type === 'win') return Array.from({ length: count }, (_, seat) => seat === receiver ? count - 1 : -1);
  if (type !== 'flow' || !valid(payer) || receiver === payer) throw new Error('เลือกคนไหลและคนโดนไหลให้ต่างกัน');
  if (!Number.isInteger(amount) || amount < 1 || amount > 1000000) throw new Error('กรอกจำนวนแต้มเป็นจำนวนเต็มตั้งแต่ 1 ถึง 1,000,000');
  return Array.from({ length: count }, (_, seat) => seat === receiver ? amount : seat === payer ? -amount : 0);
}
