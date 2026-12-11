import java.io.Console;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

/** Owner-only enrollment using GitHub CLI. Private values are sent only on stdin. */
public class ConnectSigner {
    private static final String ENV = "android-signing";
    private static final String STORE = "OKTA_MOBILE_KEYSTORE_B64";
    private static final String PASSWORD = "OKTA_MOBILE_KEYSTORE_PASSWORD";
    private static final String PIN = "OKTA_MOBILE_CERT_SHA256";

    private static void require(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }

    private static ProcessBuilder gh(String... args) {
        List<String> cmd = new ArrayList<>();
        if (System.getProperty("os.name").startsWith("Windows")) {
            // JDK 21's legacy Win32 mode drops quotes inside gh --jq arguments.
            System.setProperty("jdk.lang.Process.allowAmbiguousCommands", "false");
            Path official = Path.of(System.getenv("ProgramFiles"), "GitHub CLI", "gh.exe");
            require(Files.isRegularFile(official), "Установите GitHub CLI командой winget install --id GitHub.cli --exact.");
            cmd.add(official.toString());
        } else {
            cmd.add("gh");
        }
        cmd.addAll(List.of(args));
        var pb = new ProcessBuilder(cmd).redirectError(ProcessBuilder.Redirect.INHERIT);
        for (String name : List.of("GH_DEBUG", "GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"))
            pb.environment().remove(name);
        pb.environment().put("GH_HOST", "github.com");
        pb.environment().put("GH_PROMPT_DISABLED", "1");
        return pb;
    }

    private static String read(String... args) throws Exception {
        Process child = gh(args).start();
        child.getOutputStream().close();
        byte[] response = child.getInputStream().readAllBytes();
        int status = child.waitFor();
        require(status == 0, "GitHub CLI завершил запрос с кодом " + status + ". Причина указана в строке выше.");
        return new String(response, StandardCharsets.UTF_8).strip();
    }

    private static String names(String envPath) throws Exception {
        return read("api", "--paginate", envPath + "/secrets?per_page=100", "--jq", ".secrets[].name");
    }

    private static void putSecret(String repo, String name, byte[] bytes) throws Exception {
        Process child = gh("secret", "set", name, "--env", ENV, "--repo", "github.com/" + repo)
                .redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
        try (OutputStream stdin = child.getOutputStream()) { stdin.write(bytes); }
        require(child.waitFor() == 0, "Не записано поле " + name + ". Повторный запуск заполняет только отсутствующие поля.");
    }

    record Enrollment(String pin, Set<String> fields) {}

    // The preflight uses only GitHub metadata and runs before a password is requested.
    static Enrollment inspect(String repo, String trusted) throws Exception {
        String api = "repos/" + repo;
        String envPath = api + "/environments/" + ENV;
        String login = read("api", "user", "--jq", ".login");
        require(read("api", api, "--jq", ".permissions.admin").equals("true"), "Войдите своей учётной записью владельца подписанта.");
        require(read("api", api, "--jq", "[.owner.type, .visibility, .default_branch] | @tsv").equals("Organization\tpublic\tmain"),
                "Нужен отдельный публичный репозиторий вашей организации с основной веткой main.");
        String organization = repo.substring(0, repo.indexOf('/'));
        require(read("api", "user/memberships/orgs/" + organization, "--jq", "[.state, .role] | @tsv").equals("active\tadmin"),
                "Подключение выполняет владелец организации подписания.");
        require(trusted.equals(read("api", api + "/commits/main", "--jq", ".sha")), "main подписанта отличается от одобренного SHA.");
        require(read("api", api + "/actions/workflows/sign-mobile.yml", "--jq", ".state").equals("active"),
                "Согласованный workflow sign-mobile.yml ещё не включён.");
        require(read("api", envPath, "--jq", ".deployment_branch_policy.custom_branch_policies").equals("true"),
                "Ограничьте android-signing выбранной веткой main.");
        require(read("api", "--paginate", envPath + "/deployment-branch-policies?per_page=100", "--jq",
                ".branch_policies[] | [(.type // \"branch\"), .name] | @tsv").equals("branch\tmain"),
                "В android-signing должна быть разрешена только ветка main.");
        String reviewers = read("api", envPath, "--jq",
                ".protection_rules[]? | select(.type == \"required_reviewers\") | .reviewers[]? | [.type, (.reviewer.login // .reviewer.slug // \"\")] | @tsv");
        require(reviewers.equalsIgnoreCase("User\t" + login), "Назначьте себя единственным Required reviewer среды android-signing.");
        String existingPin = read("api", "--paginate", envPath + "/variables?per_page=100", "--jq",
                ".variables[] | select(.name == \"" + PIN + "\") | .value");
        Set<String> existing = Set.copyOf(names(envPath).lines().toList());
        require(!existingPin.isEmpty() || (!existing.contains(STORE) && !existing.contains(PASSWORD)),
                "Найдены прежние секреты без закреплённого сертификата. Сначала сверьте их происхождение.");
        return new Enrollment(existingPin, existing);
    }

    record Target(String repo, String revision, String expectedCertificate) {}

    static Target selectTarget(Console console, String[] publicArgs) {
        if (publicArgs.length == 2) {
            require(publicArgs[0].matches("[a-f0-9]{40}") && publicArgs[1].matches("[a-f0-9]{64}"),
                    "Неверная ревизия или отпечаток в комплекте подключения.");
            return new Target("Okta-Desk/Okta-Desk-Android-Signer", publicArgs[0], publicArgs[1]);
        }
        require(publicArgs.length == 0, "Используйте 04-Enable-Android.cmd из распакованного комплекта.");
        String repo = console.readLine("Репозиторий подписания (организация/Okta-Desk-Android-Signer): ").strip()
                .replaceFirst("^https://github\\.com/", "").replaceFirst("/$", "");
        require(repo.matches("[A-Za-z0-9][A-Za-z0-9-]{0,38}/Okta-Desk-Android-Signer"), "Проверьте адрес отдельного репозитория подписания.");
        String trusted = console.readLine("Одобренный SHA репозитория подписания с проверенным workflow (40 символов): ").strip();
        require(trusted.matches("[a-f0-9]{40}"), "Требуется полный SHA из проверки подписанта.");
        return new Target(repo, trusted, "");
    }

    private static void run(Console console, Path root, Target target) throws Exception {
        Path primary = root.resolve("Primary/Okta-Desk-Mobile.p12");
        Path receipt = root.resolve("verified-recovery.sha256");
        require(Files.isRegularFile(primary) && Files.isRegularFile(receipt), "Сначала пройдите 01 и 02 с копией из личного хранилища.");
        require(Files.size(primary) <= 36 * 1024, "Размер хранилища превышает допустимый для секрета.");
        byte[] encrypted = Files.readAllBytes(primary);
        char[] pass = null;
        byte[] encoded = null, passwordBytes = null;
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            require(HexFormat.of().formatHex(sha.digest(encrypted)).equals(Files.readString(receipt).strip()),
                    "Основная копия изменилась после проверки восстановления. Повторите 02.");
            String repo = target.repo();
            String trusted = target.revision();
            String api = "repos/" + repo;
            String envPath = api + "/environments/" + ENV;
            Enrollment metadata = inspect(repo, trusted);
            String existingPin = metadata.pin();
            Set<String> existing = metadata.fields();
            pass = console.readPassword("Введите пароль своего .p12 (символы скрыты): ");
            require(pass != null && pass.length > 0, "Пустой пароль.");
            KeyStore keys = KeyStore.getInstance("PKCS12");
            try (var input = new java.io.ByteArrayInputStream(encrypted)) { keys.load(input, pass); }
            String alias = "okta-desk-mobile";
            require(keys.size() == 1 && keys.isKeyEntry(alias) && keys.getKey(alias, pass) instanceof java.security.PrivateKey,
                    "Нужен проверенный ключ отдельного Mobile.");
            var cert = (X509Certificate)keys.getCertificate(alias);
            cert.checkValidity();
            String fingerprint = HexFormat.of().formatHex(sha.digest(cert.getEncoded()));
            require(target.expectedCertificate().isEmpty() || fingerprint.equals(target.expectedCertificate()),
                    "Сертификат локального ключа отличается от подтверждённого сертификата Mobile.");
            require(existingPin.isEmpty() || fingerprint.equalsIgnoreCase(existingPin),
                    "В среде закреплён другой сертификат. Существующую подпись нужно сохранить.");
            System.out.println("GitHub: " + repo + " / " + ENV + "   SHA-256 сертификата: " + fingerprint);
            require("CONNECT".equals(console.readLine("Для подключения к этому репозиторию введите CONNECT: ")), "Подключение отменено.");
            require(trusted.equals(read("api", api + "/commits/main", "--jq", ".sha")), "main успела измениться. Сначала проверьте новую ревизию.");
            if (existingPin.isEmpty()) {
                read("api", "-X", "POST", envPath + "/variables", "-f", "name=" + PIN, "-f", "value=" + fingerprint);
            }
            if (!existing.contains(STORE)) {
                encoded = java.util.Base64.getEncoder().encode(encrypted);
                putSecret(repo, STORE, encoded);
            }
            if (!existing.contains(PASSWORD)) {
                ByteBuffer buffer = StandardCharsets.UTF_8.encode(CharBuffer.wrap(pass));
                passwordBytes = new byte[buffer.remaining()];
                buffer.get(passwordBytes);
                if (buffer.hasArray()) Arrays.fill(buffer.array(), (byte)0);
                putSecret(repo, PASSWORD, passwordBytes);
            }
            Enrollment saved = inspect(repo, trusted);
            require(fingerprint.equalsIgnoreCase(saved.pin()) && saved.fields().containsAll(List.of(STORE, PASSWORD)),
                    "GitHub пока не подтвердил отпечаток и оба поля в android-signing.");
            System.out.println("OKTA_MOBILE_CI_CONFIGURED " + fingerprint);
            System.out.println("Поля среды готовы. Каждому исполнителю ещё предстоит закрытая проверка реальной подписи.");
        } finally {
            Arrays.fill(encrypted, (byte)0);
            if (pass != null) Arrays.fill(pass, '\0');
            if (encoded != null) Arrays.fill(encoded, (byte)0);
            if (passwordBytes != null) Arrays.fill(passwordBytes, (byte)0);
        }
    }

    public static void main(String[] args) {
        try {
            Console console = System.console();
            require(console != null, "Откройте 03 в обычной консоли Windows.");
            require(Runtime.version().feature() == 21, "Требуется Temurin JDK 21.");
            Target target = selectTarget(console, args);
            run(console, Path.of(System.getenv("LOCALAPPDATA"), "OktaDesk-Signing", "Mobile"), target);
        } catch (Exception ex) {
            System.err.println(ex.getMessage());
            System.exit(1);
        }
    }
}
