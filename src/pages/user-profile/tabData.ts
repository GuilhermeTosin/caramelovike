export function profileTabData(tab: string, admin: boolean) {
  return {
    owned: ["eventos", "avaliacoes"].includes(tab),
    catalog: admin && ["ownership", "verificacoes", "destaques", "busca", "qualidade"].includes(tab),
  };
}
