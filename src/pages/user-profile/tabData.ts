export function profileTabData(tab: string, admin: boolean) {
  return {
    owned: ["negocios", "eventos", "avaliacoes"].includes(tab),
    catalog: admin && ["todos-negocios", "ownership", "verificacoes", "destaques", "busca", "qualidade"].includes(tab),
  };
}
