import { describe, expect, it } from "vitest";
import { profileTabData } from "./tabData";

describe("profile tab data dependencies", () => {
  it.each(["perfil", "usuarios", "mensagens", "marketplace", "analise-negocios", "denuncias"])(
    "%s does not need a business inventory", tab => {
      expect(profileTabData(tab, true)).toEqual({ owned: false, catalog: false });
    },
  );
  it.each(["negocios", "eventos", "avaliacoes"])("%s uses the owner's list", tab => {
    expect(profileTabData(tab, true)).toEqual({ owned: true, catalog: false });
  });
  it.each(["todos-negocios", "ownership", "verificacoes", "destaques", "busca", "qualidade"])(
    "%s shares the admin catalog only for administrators", tab => {
      expect(profileTabData(tab, true).catalog).toBe(true);
      expect(profileTabData(tab, false).catalog).toBe(false);
    },
  );
});
