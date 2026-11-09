# ---- Build stage ----
FROM eclipse-temurin:21-jdk AS build
WORKDIR /src
COPY src/ src/
RUN mkdir -p /out && javac -d /out src/AcquirerSoapServer.java

# ---- Runtime stage ----
FROM eclipse-temurin:21-jre
RUN useradd --system --no-create-home app
WORKDIR /app
COPY --from=build /out/ /app/classes/
COPY wsdl/ /app/wsdl/
USER app
ENV PORT=8083 WSDL_PATH=/app/wsdl/acquirer.wsdl
EXPOSE 8083
ENTRYPOINT ["java", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-cp", "/app/classes", "AcquirerSoapServer"]
