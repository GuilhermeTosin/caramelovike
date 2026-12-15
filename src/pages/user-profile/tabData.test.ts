import { describe, expect, it } from "vitest";
import { profileTabData } from "./tabData";

describe("profile tab data dependencies", () => {
  it.each(["perfil", "usuarios", "mensagens", "marketplace", "analise-negocios", "denuncias"])(
    "%s does not need a business inventory", tab => {
      expect(profileTabData(tab, true)).toEqual({ owned: false, catalog: false });
    },
  );
  it.each(["eventos", "avaliacoes"])("%s uses the owner's list", tab => {
    expect(profileTabData(tab, true)).toEqual({ owned: true, catalog: false });
  });
  it("loads paginated business tabs without the full inventory", () => {
    expect(profileTabData("negocios", true)).toEqual({ owned: false, catalog: false });
    expect(profileTabData("todos-negocios", true)).toEqual({ owned: false, catalog: false });
  });
  it.each(["ownership", "verificacoes", "destaques", "busca", "qualidade"])(
    "%s shares the admin catalog only for administrators", tab => {
      expect(profileTabData(tab, true).catalog).toBe(true);
      expect(profileTabData(tab, false).catalog).toBe(false);
    },
  );
});
