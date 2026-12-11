// One-time owner action. Only GitHub policy and public/status metadata are processed here.
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

class OwnerSignerSetup {
    static final String REPO = "repos/Okta-Desk/Okta-Desk-Android-Signer";
    static final String HEAD = "4fc3c1e6a8f8016b4456f222ba51e5b5ae791699";
    static final String OWNER = "360002955";
    static final String CERT = "fe315aeb41d54d5f85c83d1208588b674bf7c0d9917abcdb25abfce89e38c5d9";
    static final String ENV = REPO + "/environments/android-signing";
    static final String POLICY = """
        {"name":"Okta-Desk Android signing - review main","target":"branch","enforcement":"active","bypass_actors":[],
        "conditions":{"ref_name":{"include":["refs/heads/main"],"exclude":[]}},
        "rules":[{"type":"deletion"},{"type":"non_fast_forward"},{"type":"pull_request","parameters":{
        "required_approving_review_count":1,"dismiss_stale_reviews_on_push":true,"require_code_owner_review":true,
        "require_last_push_approval":false,"required_review_thread_resolution":true}}]}
        """;

    static void require(boolean ok, String message) {
        if (!ok) throw new IllegalStateException(message);
    }
    static String gh(String input, String... args) throws Exception {
        var argv = new ArrayList<String>();
        if (System.getProperty("os.name").startsWith("Windows")) {
            // JDK 21's legacy Win32 mode drops quotes inside gh --jq arguments.
            System.setProperty("jdk.lang.Process.allowAmbiguousCommands", "false");
            Path tool = Path.of(System.getenv("ProgramFiles"), "GitHub CLI", "gh.exe");
            require(Files.isRegularFile(tool), "Нужен установленный GitHub CLI.");
            argv.add(tool.toString());
        } else argv.add("gh");
        argv.addAll(List.of(args));
        var pb = new ProcessBuilder(argv).redirectError(ProcessBuilder.Redirect.INHERIT);
        for (String k : List.of("GH_DEBUG","GH_TOKEN","GITHUB_TOKEN","GH_ENTERPRISE_TOKEN","GITHUB_ENTERPRISE_TOKEN"))
            pb.environment().remove(k);
        pb.environment().put("GH_HOST", "github.com");
        pb.environment().put("GH_PROMPT_DISABLED", "1");
        var child = pb.start();
        try (var stdin = child.getOutputStream()) {
            if (input != null) stdin.write(input.getBytes(StandardCharsets.UTF_8));
        }
        String output;
        try (var stdout = child.getInputStream()) { output = new String(stdout.readAllBytes(), StandardCharsets.UTF_8); }
        int status = child.waitFor();
        if (status != 0) throw new IOException("GitHub CLI завершил запрос с кодом " + status + ". Причина указана в строке выше.");
        return output.strip();
    }
    static String read(String endpoint, String query) throws Exception {
        return gh(null, "api", endpoint, "--jq", query);
    }
    static String reviewedMain() throws Exception {
        String current = read(REPO + "/commits/main", ".sha");
        require(current.matches("[0-9a-f]{40}"), "GitHub вернул неверную ревизию.");
        if (!HEAD.equals(current)) {
            // GitHub returns at most 300 files. An incomplete list cannot establish code equivalence.
            String allowed = ".status==\"ahead\" and .total_commits<=30 and (.files|type)==\"array\" and (.files|length)<300 and " +
                "all(.files[]; (.status==\"modified\" and (.filename==\"requesters.json\" or " +
                ".filename==\"project.md\" or .filename==\"agents.md\" or .filename==\"README.md\")) or " +
                "(.status==\"added\" and (.filename | test(\"^requests/[1-9][0-9]{0,9}[.]json$\"))))";
            require("true".equals(read(REPO + "/compare/" + HEAD + "..." + current, allowed)), "Код подписанта изменился. Передайте Codex ссылку на текущую main.");
        }
        return current;
    }
    static String policyId() throws Exception {
        return read(REPO + "/rulesets?per_page=100", ".[]|select(.name==\"Okta-Desk Android signing - review main\")|.id");
    }
    static boolean protectedMain() throws Exception {
        String rules = "any(.[]; .type==\"non_fast_forward\") and any(.[]; .type==\"deletion\") and " +
            "any(.[]; .type==\"pull_request\" and .parameters.require_code_owner_review and " +
            ".parameters.dismiss_stale_reviews_on_push and .parameters.required_approving_review_count>=1)";
        String id = policyId();
        if (id.isEmpty()) return false;
        require(id.matches("[1-9][0-9]*"), "Проверьте правило защиты main.");
        String policy = ".enforcement==\"active\" and .target==\"branch\" and .bypass_actors==[] and " +
            ".conditions.ref_name.include==[\"refs/heads/main\"] and .conditions.ref_name.exclude==[] and (.rules|"+rules+")";
        return "true".equals(read(REPO + "/rulesets/" + id, policy))
            && "true".equals(read(REPO + "/rules/branches/main", rules))
            && "true".equals(read(REPO + "/branches/main", ".protected"));
    }
    static void run() throws Exception {
        require(OWNER.equals(read("user", ".id")), "Войдите в GitHub CLI владельцем Okta-Desk.");
        require("active:admin".equals(read("user/memberships/orgs/Okta-Desk", ".state+\":\"+.role")), "Нужна учётная запись владельца организации.");
        String current = reviewedMain();
        require("true".equals(read(ENV, "(.can_admins_bypass==false) and .deployment_branch_policy.custom_branch_policies and " +
            "([.protection_rules[]|select(.type==\"required_reviewers\")|.reviewers[]|{type,id:.reviewer.id}]==[{\"type\":\"User\",\"id\":360002955}])")), "Проверьте согласующего в android-signing.");
        require("true".equals(read(ENV + "/deployment-branch-policies?per_page=100",
            ".total_count==1 and .branch_policies[0].type==\"branch\" and .branch_policies[0].name==\"main\"")), "В среду разрешено включать только main.");
        if (!protectedMain()) {
            require(policyId().isEmpty(),
                    "Правило с таким именем уже существует. Проверьте состояние правила.");
            gh(POLICY, "api", "--method", "POST", REPO + "/rulesets", "--input", "-", "--jq", ".id");
            for (int i=0; i<8 && !protectedMain(); i++) Thread.sleep(1000);
            require(protectedMain(), "GitHub пока не подтвердил действие защиты ветки.");
        }
        require(current.equals(reviewedMain()), "main успела измениться. Сверьте новую ревизию перед подключением.");
        System.out.println("OKTA_SIGNER_MAIN_PROTECTED " + current);
        String registered = gh(null, "api", REPO + "/contents/requesters.json?ref=" + current,
            "-H", "Accept: application/vnd.github.raw+json", "--jq",
            "if type==\"object\" and (keys-[\"codex\",\"kimi\"]|length)==0 and " +
            "all(.[]; type==\"number\" and .==floor and .>0 and .!=360002955) and " +
            "((to_entries|map(.value)|unique|length)==length) then length else -1 end");
        require(List.of("0","1","2").contains(registered), "Проверьте список исполнителей. Нельзя использовать учётную запись владельца для заявки.");
        if ("0".equals(registered)) {
            System.out.println("OKTA_SIGNER_WAITING_FOR_REQUESTER");
            System.out.println("Защита готова. Для первой подписи нужен подтверждённый отдельный автор заявки Codex или Kimi. Статус ведётся в задаче приложения #84.");
            return;
        }
        String pin = read(ENV + "/variables?per_page=100", ".variables[]|select(.name==\"OKTA_MOBILE_CERT_SHA256\")|.value");
        require(pin.isEmpty() || CERT.equalsIgnoreCase(pin), "В среде указан другой сертификат. Проверьте его с владельцем.");
        String present = read(ENV + "/secrets?per_page=100",
            "[.secrets[].name]|contains([\"OKTA_MOBILE_KEYSTORE_B64\",\"OKTA_MOBILE_KEYSTORE_PASSWORD\"])");
        if (!CERT.equalsIgnoreCase(pin) && "true".equals(present)) {
            throw new IllegalStateException("Поля существуют без закреплённого сертификата. Нужна проверка владельца.");
        }
        if (CERT.equalsIgnoreCase(pin) && "true".equals(present)) {
            System.out.println("OKTA_MOBILE_SIGNING_FIELDS_PRESENT");
            return;
        }
        System.out.println("Адрес и ревизия проверены. Введите пароль существующего ключа в этом окне, затем подтвердите подключение словом CONNECT.");
        System.out.println("Репозиторий   Okta-Desk/Okta-Desk-Android-Signer");
        System.out.println("Проверенный SHA   " + current);
        if (System.getProperty("os.name").startsWith("Windows")) {
            var connector = Path.of("ConnectSigner.java");
            require(Files.isRegularFile(connector), "Откройте комплект целиком и повторите.");
            byte[] digest = java.security.MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(connector));
            require(java.util.HexFormat.of().formatHex(digest).equals("45d61ee74af97a25550ead945a232d6a7afe1b7edb713bdbe179c45b0236d4ac"),
                    "Файл шага 03 отличается от проверенного. Распакуйте комплект заново.");
            var java = Path.of(System.getProperty("java.home"), "bin", "java.exe");
            var child = new ProcessBuilder(java.toString(), "-Dfile.encoding=UTF-8", connector.toString(), current, CERT).inheritIO().start();
            require(child.waitFor()==0, "Штатное подключение не завершено.");
        }
    }
    public static void main(String[] args) {
        try { run(); }
        catch (Exception e) { System.err.println(e.getMessage()); System.exit(1); }
    }
}
